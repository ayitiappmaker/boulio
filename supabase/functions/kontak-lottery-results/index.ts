import { handleResultsRequest } from '../_shared/kontakResultsHandler.mjs';

Deno.serve((request) => handleResultsRequest(request, {
  enabled: Deno.env.get('BOULIO_KONTAK_RESULTS_ENABLED'),
  baseUrl: Deno.env.get('KONTAK_RESULTS_BASE_URL'),
  token: Deno.env.get('BOULIO_RESULTS_API_KEY'),
  authorizedStates: Deno.env.get('BOULIO_KONTAK_AUTHORIZED_STATES'),
}));
