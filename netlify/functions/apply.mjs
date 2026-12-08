import { netlifyHandler } from '../../server/adapters/netlify.js';
import { handleApply } from '../../server/core/handlers.js';

export default netlifyHandler(handleApply, { method: 'POST' });
