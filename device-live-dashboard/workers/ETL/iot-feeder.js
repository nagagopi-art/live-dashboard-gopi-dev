import 'dotenv/config';
import { driver } from '../../interfaces/db/neo4j_context.js';
import fetch from "node-fetch";
const ELK_HOST = process.env.ELK_HOST;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(process.env.ELK_USER + ":" + process.env.ELK_PASS).toString('base64')
const getFeederConfigFromDB = async () => {
    const session = driver.session()
    try {
        let query = `
         MATCH(f:Feeder)<-[:HAS]-(fl:FeederLocation)<-[]-()<-[:POND_CONTAINS]-(p:Pond)<-[:SECTOR_CONTAINS]-(:Sector)<-[:FARM_CONTAINS]-(frm:Farm)
        OPTIONAL MATCH(fl)<-[:OPERATES]-(hpl:HydrophoneLocation)-[:HAS]->(hp:Hydrophone)
        return {feederLocationId:fl.id,pondName:p.name,feedername:f.name,farmName:frm.name,feederLocationName:fl.name
        }
          `;

        // console.log(query);
        let reslut = await session.run(query, {});
        return reslut.records;
    } catch (error) {
        throw error;
    }
    finally {
        await session.close();
    }
}

async function getFeederDataFromES() {
    try {
        let feederLocationDetails = await getFeederConfigFromDB();
        let url = `${ELK_HOST}/iot-feeder/_update_by_query?conflicts=proceed`
        for (let feederLocation of feederLocationDetails) {
            console.log(feederLocation.get(0))
            const { feederLocationId, pondName, feedername, farmName, feederLocationName } = feederLocation.get(0);
            const res = await fetch(url
                ,
                {
                    method: "POST",
                    headers: {
                        'Content-Type': 'application/json', 'Authorization': ELK_BASIC_AUTH
                    },
                    body: JSON.stringify({
                        "query": {
                            "term": {
                                "feederLocationId": {
                                    "value": feederLocationId
                                }
                            }
                        },
                        "script": {
                            "source": "ctx._source.farmName = params.farmName;ctx._source.pondName = params.pondName;ctx._source.feederLocationName = params.feederLocationName;",
                            "params": {
                                "feedername": feedername,
                                "pondName": pondName,
                                "farmName": farmName,
                                "feederLocationName": feederLocationName
                            }
                        }
                    })
                }
            );

            const data = await res.json();
            console.log(data);
        }


    } catch (error) {
        console.log(error);
    }


}

getFeederDataFromES()