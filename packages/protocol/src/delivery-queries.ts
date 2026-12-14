/** Fixed read-only operations. Input never contributes a query string. */
export const deliveryQueries = {
  map: `query Edges($owner:String!,$name:String!){
 repository(owner:$owner,name:$name){
  nameWithOwner defaultBranchRef{name}
  pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:DESC}){
   totalCount nodes{
    number title url headRefOid headRefName baseRefName body isDraft isCrossRepository mergeable mergeStateStatus
    files(first:100){totalCount nodes{path}}
    commits(last:1){nodes{commit{oid statusCheckRollup{state}}}}
   }
  }
  recent:pullRequests(states:MERGED,first:60,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number}}
 }
}`,
  checks: `query Checks($owner:String!,$name:String!,$number:Int!){
 repository(owner:$owner,name:$name){
  nameWithOwner
  pullRequest(number:$number){
   number title url headRefOid baseRefName headRefName state mergeCommit{oid} mergedAt
   baseRef{branchProtectionRule{requiredStatusCheckContexts}}
   commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:100){totalCount nodes{
      __typename
      ... on CheckRun{name databaseId detailsUrl url status conclusion startedAt completedAt isRequired(pullRequestNumber:$number) checkSuite{app{slug} commit{oid} workflowRun{databaseId runAttempt url workflow{name}}}}
      ... on StatusContext{context state targetUrl createdAt isRequired(pullRequestNumber:$number) commit{oid}}
   }}}}}}
  }
 }
}`,
  release: `query Delivery($owner:String!,$name:String!,$number:Int!,$tag:String!,$ref:String!){
 repository(owner:$owner,name:$name){
  nameWithOwner
  pullRequest(number:$number){number title url headRefOid state mergedAt mergeCommit{oid}}
  ref(qualifiedName:$ref){name target{... on Commit{...releaseCommit} ... on Tag{target{... on Commit{...releaseCommit}}}}}
  release(tagName:$tag){tagName url isDraft isPrerelease publishedAt description releaseAssets(first:100){totalCount nodes{name downloadUrl size digest}}}
 }
}
fragment releaseCommit on Commit{oid statusCheckRollup{state contexts(first:100){totalCount nodes{
   __typename
   ... on CheckRun{name databaseId detailsUrl url status conclusion startedAt completedAt checkSuite{app{slug} commit{oid} workflowRun{databaseId runAttempt url workflow{name}}}}
   ... on StatusContext{context state targetUrl createdAt commit{oid}}
}}}}`,
  issue: `query Proof($owner:String!,$name:String!,$number:Int!){
 repository(owner:$owner,name:$name){
  nameWithOwner issue(number:$number){number title url state closedAt body
  timelineItems(last:50,itemTypes:[CLOSED_EVENT,CROSS_REFERENCED_EVENT]){
    totalCount nodes{
      ... on ClosedEvent{closer{ ... on PullRequest{...change} ... on Commit{oid url committedDate}}}
      ... on CrossReferencedEvent{source{... on PullRequest{...change}}}
    }
  }}
 }
}
fragment change on PullRequest {number url title state mergedAt baseRefOid headRefOid commits(last:1){nodes{commit{oid committedDate}}} repository{nameWithOwner} mergeCommit{oid}}`,
} as const;
