import { Router } from 'express';
import { carrierReadingsApiRouter } from './carrier.js';
import { carrierPayloadsApiRouter } from './payloads.js';
import { carrierRoutesApiRouter } from './routes.js';
export { carrierFeederApiRouter } from './feeder.js';

// Mounted at /api/carrier. Readings and payloads sit at the root so the
// device-facing paths (/createCarrierReadings, /getconfiguration, ...) stay
// unchanged. The Feeder payload's router is exported for /api/carrier-feeder.
export const carrierApiRouter = Router();

carrierApiRouter.use('/', carrierReadingsApiRouter);
carrierApiRouter.use('/', carrierPayloadsApiRouter);
carrierApiRouter.use('/routes', carrierRoutesApiRouter);
