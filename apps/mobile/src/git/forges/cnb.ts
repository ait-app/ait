import { z } from "zod";
import {
  defineForgeFacts,
  GITHUB_LINE_ANCHOR,
  type ClientForgeLogicModule,
  type MergeCapability,
} from "@/git/client-forge-module";
import type { CheckoutPrMergeMethod } from "@ait/protocol/messages";

const CnbMergeFactsSchema = z
  .object({
    forge: z.literal("cnb"),
    state: z.string().nullable().optional().default(null),
    mergeableState: z.string().nullable().optional().default(null),
    blockedOn: z.string().nullable().optional().default(null),
    isWip: z.boolean().optional().default(false),
    isForceMerged: z.boolean().optional().default(false),
    ban: z.boolean().optional().default(false),
    checksState: z.string().nullable().optional().default(null),
    buildSn: z.string().nullable().optional().default(null),
    buildUrl: z.string().nullable().optional().default(null),
  })
  .passthrough();

export type CnbMergeFacts = z.infer<typeof CnbMergeFactsSchema>;

export { CnbMergeFactsSchema };

const CNB_MERGE_METHODS: CheckoutPrMergeMethod[] = ["merge", "squash", "rebase"];

/**
 * CNB exposes no auto-merge API, so only a direct merge is ever offered.
 * `mergeableState` and `blockedOn` are CNB's own raw fields ("mergeable" /
 * "merged" and "unblocked" / ...); a WIP or banned change request never merges.
 */
function deriveCnbMergeCapability(cnb: CnbMergeFacts): MergeCapability {
  return {
    directMergeReady:
      cnb.state === "open" &&
      cnb.mergeableState === "mergeable" &&
      cnb.blockedOn === "unblocked" &&
      !cnb.isWip &&
      !cnb.ban,
    canEnableAutoMerge: false,
    autoMergeEnabled: false,
    canDisableAutoMerge: false,
    mergeBlockedByQueue: false,
    allowedMethods: CNB_MERGE_METHODS,
    preferredMethod: null,
  };
}

export const cnbForgeLogic = {
  id: "cnb",
  urlGrammar: {
    treeInfix: "/-/tree/",
    blobInfix: "/-/blob/",
    lineAnchor: GITHUB_LINE_ANCHOR,
    referencePaths: [
      { kind: "change_request", infix: "/-/pulls/" },
      { kind: "issue", infix: "/-/issues/" },
    ],
  },
  facts: defineForgeFacts({
    family: "cnb",
    schema: CnbMergeFactsSchema,
    deriveMergeCapability: deriveCnbMergeCapability,
  }),
} satisfies ClientForgeLogicModule<CnbMergeFacts>;
