import 'dotenv/config'
import fetch from "node-fetch";
const ELK_HOST = process.env.ELK_HOST;
const ELK_BASIC_AUTH = 'Basic ' + Buffer.from(process.env.ELK_USER + ":" + process.env.ELK_PASS).toString('base64')
export const createTemplate = async () => {
    try {
        const res = await fetch(
            `${ELK_HOST}/_template/iot_template`,
            {
                method: "PUT",
                body:JSON.stringify( {
                    "index_patterns": ["iot*"],
                    "mappings": {
                      "dynamic_templates": [
                        {
                          "keywords": {
                            "match_mapping_type": "string",
                            "mapping": {
                              "type": "keyword"
                            }
                          }
                        }
                      ]
                    }
                  }),
                headers: { "Content-Type": "application/json", 'Authorization': ELK_BASIC_AUTH },
            }
        );
        let resut = await res.json();
        console.log(resut);

    } catch (err) {
        console.log(err.message); //can be console.error
        throw (err)
    }
};

await createTemplate()