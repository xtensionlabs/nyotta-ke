import { netlifyHandler } from '../../server/adapters/netlify.js';
import { handleStatus } from '../../server/core/handlers.js';

export default netlifyHandler(handleStatus, { method: 'GET' });
