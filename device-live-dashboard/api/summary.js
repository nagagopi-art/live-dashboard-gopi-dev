import express from 'express';
import { logger } from '../interfaces/logger.js';
import { dosummaryFromDB, getcropsummaryFromDB } from '../interfaces/db/summary.js';
const { Router } = express;
export const summaryApiRouter = Router();

const cropsummary = (async (request, response) => {
    try {
        let { farmId,year } = request.query;
        if (!farmId || !year) {
            return response.status(400).json({ "message": "Missing required fields farmId and year", data: [] })
        }
        let result = await getcropsummaryFromDB(farmId, year);
        const currentEpoch = Math.floor(Date.now() / 1000)
        result = result.map(x=>{
            let doc=0;
            if(x.cropStatus==='HARVESTED'){
                const diffInMs = Math.abs(x.harvestDate - x.stockingDate);
                doc = Math.floor(diffInMs / (60 * 60 * 24));
            }
            else{
                
                const diffInMs = Math.abs(currentEpoch - x.stockingDate);
                doc = Math.floor(diffInMs / (60 * 60 * 24));
            }

            const stockingDensity = ((x.totalTransferredCount/x.hectares)*10000).toFixed(2);
            const week= Math.floor(doc/7);

            // if partial harvest is done then 
            if(x.isPartialHarvestDone){
                // update the partial harvest date also similar like stocking date for all harvests
                x.partialHarvests = x.partialHarvests.map(ph => ({...ph, date: new Date((ph.date || 0)*1000).toISOString()}));
            }

            return {
                ...x,
                stockingDensity: stockingDensity,
                hectares:x.hectares.toFixed(2),
                doc:doc,
                week:week,
                weeklyIncrement:(x.abw/x.week).toFixed(2),
                stockingDate:new Date((x.stockingDate||0)*1000).toISOString(),
                cropCreatedAt:new Date((x.cropCreatedAt||0)*1000).toISOString(),
                harvestDate:x.harvestDate?new Date((x.harvestDate||0)*1000).toISOString():''
            }
        })

        response.status(200).json({ "message": "success", data: result });
    } catch (error) {
        response.status(400).json({ "message": "Internal server error", data: [] });
    }
});

const dosummary = (async (request, response) => {
    try {
        let { farmId = '', startDate, endDate } = request.query;
        if (!farmId || !startDate || !endDate) {
            return response.status(400).send('missing required farmId,startDate,endDate')
        }
        const { tz = "Asia/Kolkata" } = request.headers;
        let results = await getAllPondsInFarmFromDB(farmId);
        const pondsMap = Object.assign({}, ...results.map(item => item.get(0)));
        const pondIds = Object.keys(pondsMap);
        let doResponse = [];
        if (pondIds.length > 0) {
            const [_, _doResults, _waterExchangeResults, _aerationResults] = await dosummaryFromDB(tz, farmId, pondIds, startDate, endDate);
            let doResults = _doResults.rows;
            let waterExchangeResults = _waterExchangeResults.rows;
            let aerationResults = _aerationResults.rows;
            if (doResults.length > 0) {
                for (const item of doResults) {
                    const { pondId, date, dos } = item;

                    const amsDos = dos.find(x => x.meridiem === 'AM') || {};
                    const pmsDos = dos.find(x => x.meridiem === 'PM') || {};

                    const pondObservations = waterExchangeResults.find(x => x.pondId === pondId && x.date === date) || {};
                    let aeration = aerationResults.filter(x => x.pondId === pondId && new Date(x.date) >= new Date(date))?.at(-1);

                    doResponse.push({
                        pondId: pondId,
                        pondName: pondsMap[pondId] || '',
                        date: date,
                        "doAM": amsDos.lastValue,
                        "epochAM": amsDos.lastEpoch,
                        "tempAM": amsDos.lastTemp,
                        "doPM": pmsDos.lastValue,
                        "epochPM": pmsDos.lastEpoch,
                        "tempPM": pmsDos.lastTemp,
                        "waterExchange": pondObservations.waterExchange || 0,
                        "transparencyAm": pondObservations.transparencyAm || 0,
                        "transparencyPm": pondObservations.transparencyPm || 0,
                        "phAm": pondObservations.phAm || 0,
                        "phPm": pondObservations.phPm || 0,
                        "salinity": pondObservations.salinity || 0,
                        "aerationHp": aeration?.aerationhp || 0,
                        "waterExchangeEpoch": pondObservations.epoch || 0,
                        "aerationEpoch": aeration?.epoch || 0,
                    });
                }
            }
        }

        return response.status(200).json({ "message": "success", data: doResponse });
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

summaryApiRouter.get('/cropsummary', cropsummary);
summaryApiRouter.get('/dosummary', dosummary);
