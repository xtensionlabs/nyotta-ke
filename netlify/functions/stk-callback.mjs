import { netlifyHandler } from '../../server/adapters/netlify.js';
import { handleCallback } from '../../server/core/handlers.js';

// Safaricom calls this URL: https://<your-site>/.netlify/functions/stk-callback
export default netlifyHandler(handleCallback, { method: 'POST' });
