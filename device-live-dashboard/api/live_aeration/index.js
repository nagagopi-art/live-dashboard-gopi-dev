import { Router } from 'express';
import { aerationStatsApiRouter } from './stats.js';
import { aerationConfigsApiRouter } from './aeration-configs.js';
import { doRulesApiRouter } from './do-rules.js';
import { aerationTemplatesApiRouter } from './aeration-templates.js';
import { aerationTemplateSlotsApiRouter } from './aeration-template-slots.js';
import { routineTemplatesApiRouter } from './routine-templates.js';
import { currentRunningRoutineApiRouter } from './current-running-routine.js';
import { aerationStarterRoutineApiRouter } from './starter-routine.js';
import { aerationDASRoutineApiRouter } from './das-routine.js';
import { routineTemplateDailyApiRouter } from './routine-template-daily.js';
import { aerationMetricsApiRouter } from './metrics.js';

export const liveAerationApiRouter = Router();

liveAerationApiRouter.use('/aeration-configs', aerationConfigsApiRouter);
liveAerationApiRouter.use('/do-rules', doRulesApiRouter);
liveAerationApiRouter.use('/aeration-templates', aerationTemplatesApiRouter);
liveAerationApiRouter.use('/aeration-template-slots', aerationTemplateSlotsApiRouter);
liveAerationApiRouter.use('/routine-templates', routineTemplatesApiRouter);
liveAerationApiRouter.use('/current-running-routine', currentRunningRoutineApiRouter);
liveAerationApiRouter.use('/routine-template-daily', routineTemplateDailyApiRouter);
liveAerationApiRouter.use('/starter', aerationStarterRoutineApiRouter);
liveAerationApiRouter.use('/das', aerationDASRoutineApiRouter);
liveAerationApiRouter.use('/stats', aerationStatsApiRouter);
liveAerationApiRouter.use('/metrics', aerationMetricsApiRouter);
