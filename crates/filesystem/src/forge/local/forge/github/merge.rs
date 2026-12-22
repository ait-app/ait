//! GitHub merge policy, refreshed independently of any cached review before a write.
use super::{ForgeFailureKind, forge_error, parse_repo_from_pull_url};
use super::{Github, Result, field, invalid, number, review, review_number};
use serde_json::{Value, json};

pub(in crate::forge::local::forge) const FIELDS: &str = r"
      id state isDraft mergeStateStatus viewerCanUpdate viewerCanUpdateBranch
      viewerCanEnableAutoMerge viewerCanDisableAutoMerge viewerCanReopen viewerDidAuthor
      viewerCanDeleteHeadRef headRef { id target { oid } }
      repository { viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
                   viewerDefaultMergeMethod autoMergeAllowed }
      squashTitle: viewerMergeHeadlineText(mergeType:SQUASH)
      squashBody: viewerMergeBodyText(mergeType:SQUASH)
      mergeTitle: viewerMergeHeadlineText(mergeType:MERGE)
      mergeBody: viewerMergeBodyText(mergeType:MERGE)
      autoMergeRequest { mergeMethod enabledBy { login } }
      mergedBy { login } mergedAt mergeCommit { oid }
";

/// Summarize the server's policy for display without exposing mutable node IDs.
pub(in crate::forge::local::forge) fn policy(pr: &Value) -> Option<Value> {
    let repo = &pr["repository"];
    let mut allowed = Vec::new();
    for (name, flag) in [
        ("SQUASH", "squashMergeAllowed"),
        ("REBASE", "rebaseMergeAllowed"),
        ("MERGE", "mergeCommitAllowed"),
    ] {
        if repo[flag] == true {
            allowed.push(name);
        }
    }
    let write = matches!(
        repo["viewerPermission"].as_str(),
        Some("ADMIN" | "MAINTAIN" | "WRITE")
    );
    let auto = &pr["autoMergeRequest"];
    Some(json!({
        "allowed":allowed,"preferred":repo["viewerDefaultMergeMethod"],
        "state":pr["mergeStateStatus"].as_str()?, "write":write,
        "canReady":pr["viewerDidAuthor"]==true||write,
        "canUpdate":pr["viewerCanUpdateBranch"]==true,
        "canReopen":pr["viewerCanReopen"]==true,
        "canDelete":pr["viewerCanDeleteHeadRef"]==true && pr["headRef"]["target"]["oid"]==pr["headRefOid"] && pr["headRef"]["id"].is_string(),
        "canEnableAuto":repo["autoMergeAllowed"]==true && pr["viewerCanEnableAutoMerge"]==true,
        "canDisableAuto":pr["viewerCanDisableAutoMerge"]==true,
        "autoBy":auto["enabledBy"]["login"],"autoMethod":auto["mergeMethod"],
        "by":pr["mergedBy"]["login"], "at":pr["mergedAt"], "oid":pr["mergeCommit"]["oid"],
        "squashTitle":pr["squashTitle"],"squashBody":pr["squashBody"],
        "mergeTitle":pr["mergeTitle"],"mergeBody":pr["mergeBody"]
    }))
}

fn stale() -> super::ForgeRuntimeError {
    forge_error(
        ForgeFailureKind::Invalid,
        "HEAD_CHANGED: New commits. Refresh and review again.",
    )
}

fn verify(pr: &Value, input: &Value, id: u64) -> Result<()> {
    if number(pr)? != id || pr["url"] != field(input, "expectedUrl")? {
        return Err(invalid());
    }
    if pr["headRefOid"] != field(input, "headSha")? {
        return Err(stale());
    }
    Ok(())
}

impl Github<'_> {
    // Resolve the checkout's upstream using gh, never a caller-supplied repository or node ID.
    fn target(&self, input: &Value) -> Result<Value> {
        let id = review_number(input)?.ok_or_else(invalid)?;
        let current = review::view_pr(
            self.forge,
            self.cwd,
            self.context,
            Some(id),
            "number,url,headRefOid",
        )?;
        verify(&current, input, id)?;
        let (owner, name) =
            parse_repo_from_pull_url(field(&current, "url")?).ok_or_else(invalid)?;
        let query = format!(
            r"query MergeTarget($owner:String!,$name:String!,$number:Int!){{
          repository(owner:$owner,name:$name){{pullRequest(number:$number){{
            number url headRefOid {FIELDS}
          }}}}
        }}"
        );
        let mut response = self.graphql(&query, &json!({"owner":owner,"name":name,"number":id}))?;
        let pr = response["data"]["repository"]["pullRequest"].take();
        verify(&pr, input, id)?;
        Ok(pr)
    }

    /// Perform a confirmed action on a fresh, numbered pull request, rejecting stale heads.
    pub(super) fn merge_action(&self, input: &Value, action: &str) -> Result<()> {
        let pr = self.target(input)?;
        let rules = policy(&pr).ok_or_else(invalid)?;
        let id = field(&pr, "id")?;
        let head = field(&pr, "headRefOid")?;
        let open = pr["state"] == "OPEN";
        let active = open && pr["isDraft"] == false;
        let method = &input["method"];
        let allowed = rules["allowed"]
            .as_array()
            .is_some_and(|items| items.contains(method));
        let writable = active && rules["write"] == true && allowed;
        let (mutation, variables) = match action {
            "merge"
                if writable && matches!(rules["state"].as_str(), Some("CLEAN" | "UNSTABLE")) =>
            {
                return self.merge_now(&pr, input);
            }
            "updateBranch"
                if active
                    && rules["state"] == "BEHIND"
                    && rules["canUpdate"] == true
                    && matches!(method.as_str(), Some("MERGE" | "REBASE")) =>
            {
                (
                    "updatePullRequestBranch",
                    json!({"pullRequestId":id,"expectedHeadOid":head,"updateMethod":method}),
                )
            }
            "autoMerge" if writable && rules["canEnableAuto"] == true => (
                "enablePullRequestAutoMerge",
                json!({"pullRequestId":id,"expectedHeadOid":head,"mergeMethod":method}),
            ),
            "cancelAutoMerge" if open && rules["canDisableAuto"] == true => {
                ("disablePullRequestAutoMerge", json!({"pullRequestId":id}))
            }
            "ready" if open && pr["isDraft"] == true && rules["canReady"] == true => {
                ("markPullRequestReadyForReview", json!({"pullRequestId":id}))
            }
            "reopen" if pr["state"] == "CLOSED" && rules["canReopen"] == true => {
                ("reopenPullRequest", json!({"pullRequestId":id}))
            }
            "deleteHead" if pr["state"] == "MERGED" && rules["canDelete"] == true => {
                ("deleteRef", json!({"refId":pr["headRef"]["id"]}))
            }
            _ => return Err(invalid()),
        };
        let mut kind = mutation.to_owned();
        kind[..1].make_ascii_uppercase();
        let query = format!(
            "mutation($input:{kind}Input!){{{mutation}(input:$input){{clientMutationId}}}}"
        );
        let result = self.graphql(&query, &json!({"input":variables}))?;
        if !result["data"][mutation].is_object() {
            return Err(invalid());
        }
        Ok(())
    }

    fn merge_now(&self, pr: &Value, input: &Value) -> Result<()> {
        let method = field(input, "method")?;
        let (owner, name) = parse_repo_from_pull_url(field(pr, "url")?).ok_or_else(invalid)?;
        let endpoint = format!("repos/{owner}/{name}/pulls/{}/merge", number(pr)?);
        let mut body =
            json!({"merge_method":method.to_ascii_lowercase(),"sha":field(pr,"headRefOid")?});
        if method != "REBASE" {
            if input.get("headline").is_some() {
                let title = field(input, "headline")?;
                if title.contains(['\r', '\n']) {
                    return Err(invalid());
                }
                body["commit_title"] = json!(title);
            }
            if let Some(text) = input["body"].as_str() {
                if text.len() > 65_536 {
                    return Err(invalid());
                }
                body["commit_message"] = json!(text);
            }
        }
        match self.api("PUT", &endpoint, &body) {
            Ok(data) if data["merged"] == true => Ok(()),
            Ok(_) => Err(invalid()),
            Err(error)
                if error
                    .message
                    .to_ascii_lowercase()
                    .contains("head branch was modified") =>
            {
                Err(stale())
            }
            Err(error) => Err(error),
        }
    }
}
