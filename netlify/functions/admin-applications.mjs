import { netlifyHandler } from '../../server/adapters/netlify.js';
import { handleAdminList } from '../../server/core/handlers.js';

export default netlifyHandler(handleAdminList, { method: 'GET' });
