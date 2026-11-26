// Protocol fixtures for the mock mode. Metro bundles the JSON files of packages/protocol as they are.
import jobs from '../../../../packages/protocol/fixtures/api.jobs.json'
import manifestResponse from '../../../../packages/protocol/fixtures/api.manifest-response.json'

export const fixtures = { jobs: jobs as unknown, manifestResponse: manifestResponse as unknown }
