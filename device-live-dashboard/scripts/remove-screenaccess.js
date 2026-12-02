import neo4j from "neo4j-driver";
import { config } from "dotenv";
config();

const driver = neo4j.driver(process.env.NEO_HOST || "bolt://localhost:7687", neo4j.auth.basic(process.env.NEO_HOST_USER || "neo4j", process.env.NEO_HOST_PASSWORD || "123123123"), { disableLosslessIntegers: true });

/**
 * Removes a single screenaccess from all User nodes based on the page name.
 * @param {string} pageToRemove - The page name to remove from screenaccess.
 */
async function removeScreenAccessFromAllUsers(pageToRemove) {
    const session = driver.session();
    try {
        // Fetch all users with screenaccess
        const fetchQuery = `
            MATCH (u:User)
            WHERE u.screenaccess IS NOT NULL
            RETURN u.id AS userId, u.screenaccess AS screenaccess
        `;
        const fetchResult = await session.run(fetchQuery);
        const users = fetchResult.records;

        if (users.length === 0) {
            console.log('No users with screenaccess found.');
            return;
        }

        let updatedCount = 0;

        for (const record of users) {
            const userId = record.get('userId');
            const screenaccessStr = record.get('screenaccess');

            // Parse the screenaccess JSON
            let screenaccess;
            try {
                screenaccess = JSON.parse(screenaccessStr);
            } catch (e) {
                console.error(`Failed to parse screenaccess for user ${userId}:`, e);
                continue;
            }

            // Filter out the entry with the matching page
            const filteredAccess = screenaccess.filter(access => access.page !== pageToRemove);

            if (filteredAccess.length === screenaccess.length) {
                // No change needed
                continue;
            }

            // Stringify back
            const newScreenaccessStr = JSON.stringify(filteredAccess);

            // Update the user node
            const updateQuery = `
                MATCH (u:User {id: $userId})
                SET u.screenaccess = $newScreenaccess, u.updatedAt = datetime()
                RETURN u
            `;
            await session.run(updateQuery, { userId, newScreenaccess: newScreenaccessStr });
            updatedCount++;
        }

        console.log(`Successfully updated screenaccess for ${updatedCount} users, removing page "${pageToRemove}".`);
    } catch (error) {
        console.error('Error removing screenaccess:', error);
    } finally {
        await session.close();
    }
}

// removeScreenAccessFromAllUsers("livestatus").then(() => {
//     console.log('Script completed.');
//     process.exit(0);
// }).catch(err => {
//     console.error('Script failed:', err);
//     process.exit(1);
// });
