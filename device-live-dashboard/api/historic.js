import express from 'express';
import { getDataFromELK } from '../interfaces/elk.js';
import { authenticateUser, logUserActivity } from './auth-platform.js';
const { Router } = express;
export const historicApiRouter = Router();
const getPackets = (async (request, response) => {
    try {
        let { index,startDate, endDate,filters='[]',fields } = request.query;
        filters=JSON.parse(filters);
        if (!index || !startDate || !endDate) {
            return response.status(400).send('Missing required fields,index,startDate and endDate');
        }
        startDate=startDate.replace(" ","+");
        endDate=endDate.replace(" ","+");

        // Optional: restrict returned _source to a subset of fields.
        // Accepts a JSON array (?fields=["frameType","epoch"]) or a comma-separated list
        // (?fields=frameType,operationMode,epoch,fr,dispensed_feed).
        let sourceFields = null;
        if (fields) {
            try {
                const parsed = JSON.parse(fields);
                sourceFields = Array.isArray(parsed) ? parsed : null;
            } catch {
                sourceFields = fields.split(',').map(f => f.trim()).filter(Boolean);
            }
        }

        const body={
          "size": 9999,
            ...(sourceFields && sourceFields.length ? { "_source": sourceFields } : {}),
            "query": {
              "bool": {
                "filter": [
                  { "range": { "@timestamp": { "gte": `${startDate}`,"lte": `${endDate}` }}},
                  ...filters
                ]
              }
            }
          }
        let getPacketsResult = await getDataFromELK(index,JSON.stringify(body) );
        
        return response.status(200).send(getPacketsResult?.hits?.hits.map(x=>x._source)||[]);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});
const getAggregations = (async (request, response) => {
    try {
        let { index,query,aggs } = request.body;
        
        if (!index || !query || !aggs) {
            return response.status(400).send('Missing required fields,index,query and aggs');
        }
        const body={
            "size": 0,
            "query": query,
            "aggs": aggs
        };
        let getAggregationsResult = await getDataFromELK(index,JSON.stringify(body) );
        
        return response.status(200).send(getAggregationsResult?.aggregations||[]);
    } catch (error) {
        response.status(400).send("Internal server error");
    }
});

historicApiRouter.get('/getPackets', getPackets);
historicApiRouter.post('/getAggregations', getAggregations);