// entur/graphql.js — minimal GraphQL-over-HTTP client for Entur.
import { ET_CLIENT_NAME } from './config.js';

export class GraphQLError extends Error {
  constructor(message, errors) {
    super(message);
    this.name = 'GraphQLError';
    this.errors = errors;
  }
}

/**
 * POST a GraphQL query. Resolves with `data`, rejects on HTTP or GraphQL errors.
 * Pass an AbortSignal to cancel (e.g. when the map moves again).
 */
export async function gqlRequest(url, query, variables = {}, { signal } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'ET-Client-Name': ET_CLIENT_NAME,
    },
    body: JSON.stringify({ query, variables }),
    signal,
  });
  if (!res.ok) throw new GraphQLError(`HTTP ${res.status} from ${url}`, null);
  const body = await res.json();
  if (body.errors && body.errors.length) {
    throw new GraphQLError(body.errors.map(e => e.message).join('; '), body.errors);
  }
  return body.data;
}
