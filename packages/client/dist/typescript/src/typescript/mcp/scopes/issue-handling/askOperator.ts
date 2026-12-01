import fetch from "@codm/client-typescript/typescript/mcp/scopes/issue-handling/_http";
import type { AskOperatorMutationRequest, AskOperatorMutationResponse, AskOperatorPathParams } from "../../../types/AskOperator.ts";
import type { ResponseErrorConfig } from "@codm/client-typescript/typescript/mcp/scopes/issue-handling/_http";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types";

/**
 * @description Ask the group a question (fire-and-forget). Give 2-6 short options and mark the one you recommend; people can always answer something else
 * {@link /threads/:threadId/issues/:issueId/operator-questions}
 */
export async function askOperatorHandler({ threadId, issueId, data }: { threadId: AskOperatorPathParams["threadId"]; issueId: AskOperatorPathParams["issueId"]; data: AskOperatorMutationRequest }): Promise<Promise<CallToolResult>> {


  const requestData = data

  const res = await fetch<AskOperatorMutationResponse, ResponseErrorConfig<Error>, AskOperatorMutationRequest>({ method : "POST", url : `/threads/${threadId}/issues/${issueId}/operator-questions`, data : requestData })
  return {
              content: [
                {
                  type: 'text',
                  text: res.data === undefined ? 'OK' : JSON.stringify(res.data)
                }
              ],
              structuredContent: { data: res.data }
             }
}