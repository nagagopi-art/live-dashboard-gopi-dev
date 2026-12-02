import 'dotenv/config';
import { migrate } from "postgres-migrations"
import Pool from 'pg-pool';
import { config } from "./interfaces/db/db_config.js";


(async()=>{
    const pool = new Pool(config) // or a Pool, or a PoolClient
    var client = await pool.connect()
    try {
        console.log("Started postgres migrations");
        await migrate({ client }, "./migrations");
        console.log("Postgres migrations completed");
    }
    catch (error) {
        console.log(error);
    }
    finally {
        client.release()
        await pool.end();
        console.log("DB connection closed");
    }
})();
