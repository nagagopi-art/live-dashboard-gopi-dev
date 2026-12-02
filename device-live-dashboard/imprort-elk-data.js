const fetch = require('node-fetch');

const elasticUrl = 'http://localhost:9200/your-index-name/_search?scroll=1m'; // Replace with your Elasticsearch URL
const queryBody = {
  query: {
    // Your query here
  },
  size: 10, // Number of documents to fetch per request
};

async function fetchDocuments() {
  let cursor = '';

  while (true) {
    const response = await fetch(elasticUrl + (cursor ? '&scroll_id=' + cursor : ''), {
      method: 'POST',
      body: JSON.stringify(queryBody),
      headers: { 'Content-Type': 'application/json' },
    });

    const data = await response.json();

    if (data.hits.hits.length === 0) {
      break; // No more documents
    }

    for (const hit of data.hits.hits) {
      console.log(hit._source); // Process each document
    }

    cursor = data._scroll_id; // Get the cursor for the next request
  }
}

fetchDocuments();