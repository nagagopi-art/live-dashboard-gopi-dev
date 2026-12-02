import express from 'express';

// v1
import { feederModesApiRouter } from './feeder-modes.js';
import { feedTypesApiRouter } from './feed-type.js';
import { feedTemplatesApiRouter } from './feed-templates.js';
import { routineTemplateApiRouter } from './routine-template.js';
import { routineTemplateDailyApiRouter } from './routine-template-daily.js';
import { feederRunningModeApiRouter } from './feeder-running-mode.js';

// v2
import { feederModesV2ApiRouter } from './feeder-modes-v2.js';
import { feedTypesV2ApiRouter } from './feed-type-v2.js';
import { feedTemplatesV2ApiRouter } from './feed-templates-v2.js';
import { routineTemplateV2ApiRouter } from './routine-template-v2.js';
import { routineTemplateDailyV2ApiRouter } from './routine-template-daily-v2.js';
import { feederRunningModeV2ApiRouter } from './feeder-running-mode-v2.js';

const { Router } = express;
export const liveFeedApiRouter = Router();

// ── v1 routes ─────────────────────────────────────────────────────────────────
liveFeedApiRouter.use('/feeder-modes', feederModesApiRouter);
liveFeedApiRouter.use('/feed-types', feedTypesApiRouter);
liveFeedApiRouter.use('/feed-templates', feedTemplatesApiRouter);
liveFeedApiRouter.use('/routine-templates', routineTemplateApiRouter);
liveFeedApiRouter.use('/routineTemplateDaily', routineTemplateDailyApiRouter);
liveFeedApiRouter.use('/feederRunningModes', feederRunningModeApiRouter);

// ── v2 routes ─────────────────────────────────────────────────────────────────
liveFeedApiRouter.use('/v2/feeder-modes', feederModesV2ApiRouter);
liveFeedApiRouter.use('/v2/feed-types', feedTypesV2ApiRouter);
liveFeedApiRouter.use('/v2/feed-templates', feedTemplatesV2ApiRouter);
liveFeedApiRouter.use('/v2/routine-templates', routineTemplateV2ApiRouter);
liveFeedApiRouter.use('/v2/routineTemplateDaily', routineTemplateDailyV2ApiRouter);
liveFeedApiRouter.use('/v2/feederRunningModes', feederRunningModeV2ApiRouter);
