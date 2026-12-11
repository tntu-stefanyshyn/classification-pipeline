from typing import Any, Dict, Optional
if __package__ and __package__ != "graphql":
  from .graphqlRequest import graphqlRequest
else:
  from graphql.graphqlRequest import graphqlRequest

def completePipeline(
  backend_url: str,
  pipelineId: str,
  payload: Dict[str, Any],
  executionId: str,
  token: Optional[str] = None,
  machineInfo: Optional[Dict[str, Any]] = None,
):
  mutation = """
  mutation CompletePipeline($input: CompletePipelineInput!) {
    completePipeline(input: $input)
  }
  """

  variables: Dict[str, Any] = {
    "input": {
      "payload": payload,
      "pipelineId": pipelineId,
      "executionId": executionId,
    }
  }
  if machineInfo is not None:
    variables["input"]["machineInfo"] = machineInfo
  print(
    {
      "backend_url": backend_url,
      "mutation": mutation,
      "data": variables,
    }
  )
  return graphqlRequest(backend_url, mutation, variables, token)
