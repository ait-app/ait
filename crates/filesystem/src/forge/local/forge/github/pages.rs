//! Cursor-based GitHub review reads. Values are GraphQL variables, never query text.
use super::{Github, Result, field, invalid, number, parse_repo_from_pull_url};
use serde_json::{Value, json};

impl Github<'_> {
    fn page(&self, query: &str, vars: &Value) -> Result<Value> {
        let request = super::Request::Graph(query, vars.clone());
        let output = self.forge.fetch(self.cwd, self.context, request, || {
            self.graphql(query, vars).map(|v| v.to_string())
        })?;
        super::parse_json(&output)
    }

    fn page_variables(&self, input: &Value) -> Result<Value> {
        let url = field(input, "url")?;
        let id = number(input)?;
        let (owner, name) = parse_repo_from_pull_url(url).ok_or_else(invalid)?;
        if url != format!("https://{}/{owner}/{name}/pull/{id}", self.context.host) {
            return Err(invalid());
        }
        if !format!("{owner}/{name}").eq_ignore_ascii_case(&self.context.project_path) {
            let pr = self.view("pr", id, "url,number")?;
            if pr["url"] != url || pr["number"] != id {
                return Err(invalid());
            }
        }
        let cursor = input["cursor"].as_str();
        if cursor.is_some_and(|s| s.len() > 1024) {
            return Err(invalid());
        }
        Ok(json!({"owner":owner,"name":name,"cursor":cursor}))
    }

    pub(super) fn choices(&self, input: &Value) -> Result<Value> {
        let mut vars = self.page_variables(input)?;
        let selection = match field(input, "field")? {
            "labels" => {
                "labels(first:50,after:$cursor,query:$q){nodes{name color} pageInfo{endCursor hasNextPage}}"
            }
            "reviewers" => {
                "collaborators(first:50,after:$cursor,query:$q){nodes{name:login} pageInfo{endCursor hasNextPage}}"
            }
            "assignees" => {
                "assignableUsers(first:50,after:$cursor,query:$q){nodes{name:login} pageInfo{endCursor hasNextPage}}"
            }
            _ => return Err(invalid()),
        };
        let term = input["query"].as_str().unwrap_or_default().trim();
        if term.len() > 256 {
            return Err(invalid());
        }
        vars["q"] = json!(term);
        let query="query($owner:String!,$name:String!,$q:String!,$cursor:String){repository(owner:$owner,name:$name){page:SELECTION}}".replace("SELECTION",selection);
        let data = self.page(&query, &vars)?;
        let page = &data["data"]["repository"]["page"];
        let items = page["nodes"].as_array().ok_or_else(invalid)?;
        Ok(json!({"items":items,"next":next(page)}))
    }
}
fn next(page: &Value) -> Option<&str> {
    let info = &page["pageInfo"];
    info["endCursor"]
        .as_str()
        .filter(|_| info["hasNextPage"] == true)
}

impl Github<'_> {
    pub(super) fn commits(&self, input: &Value) -> Result<Value> {
        let mut vars = self.page_variables(input)?;
        vars["number"] = json!(number(input)?);
        let data=self.page(r"query($owner:String!,$name:String!,$number:Int!,$cursor:String){
   repository(owner:$owner,name:$name){pullRequest(number:$number){
     headRefOid url
     commits(first:50,after:$cursor){
       nodes{commit{oid url messageHeadline committedDate author{name avatarUrl user{login}} statusCheckRollup{state}}}
       pageInfo{endCursor hasNextPage}
     }
   }}
 }",&vars)?;
        let pr = &data["data"]["repository"]["pullRequest"];
        if pr["url"] != input["url"] || pr["headRefOid"] != field(input, "headSha")? {
            return Err(invalid());
        }
        let page = &pr["commits"];
        let items = page["nodes"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .filter_map(|row| row.get("commit"))
            .collect::<Vec<_>>();
        Ok(json!({"items":items,"next":next(page)}))
    }
}
