import { handleRequest } from './handler.mjs';

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  }
};
