import { audit } from './audit.js';
import { PGlite } from '../vendor/index.js';

self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ result: await audit(data, PGlite) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
