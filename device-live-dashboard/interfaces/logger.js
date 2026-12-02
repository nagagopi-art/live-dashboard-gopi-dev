import winston from "winston";
import { ecsFormat } from "@elastic/ecs-winston-format";

import  "winston-daily-rotate-file";

export const logger = winston.createLogger({
    level: 'info',
    format: ecsFormat({ convertReqRes: true }),//winston.format.json(),
    defaultMeta: { service: 'SS-API' },
    transports: [
        // new winston.transports.Console(),
        //
        // - Write all logs with importance level of `error` or less to `error.log`
        // - Write all logs with importance level of `info` or less to `combined.log`
        //
        // new winston.transports.File({ dirname:'./logs',filename: 'lanapp-ss-api.log', level: 'error' }),
        new winston.transports.DailyRotateFile({ filename: 'logs/lanapp-ss-api-rotate-%DATE%.log', datePattern: "YYYY-MM-DD", maxFiles: "7d", }),
    ],
});

// Dedicated log file for setFeederConfigToZoneV2 failures (errors / no rows updated)
export const feederConfigZoneLogger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(winston.format.timestamp(), winston.format.json()),
    defaultMeta: { service: 'SS-API', api: 'setFeederConfigToZoneV2' },
    transports: [
        new winston.transports.DailyRotateFile({ filename: 'logs/feeder-config-zone-v2-%DATE%.log', datePattern: "YYYY-MM-DD", maxFiles: "30d", }),
    ],
});

//
// If we're not in production then log to the `console` with the format:
// `${info.level}: ${info.message} JSON.stringify({ ...rest }) `
//
if (process.env.NODE_ENV !== 'production') {
    logger.add(new winston.transports.Console({
        format: winston.format.simple(),
    }));
}