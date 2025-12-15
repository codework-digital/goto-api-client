const fs = require('fs');

const data = fs.readFileSync('d:/Source/visto/lure-goto/GoToConnect.postman_collection.json', 'utf8');
const json = JSON.parse(data);

function findItems(items, path = '') {
    items.forEach(item => {
        const currentPath = path ? `${path} > ${item.name}` : item.name;

        if (item.request) {
            // check if url matches
            const urlPart = item.request.url.path ? item.request.url.path.join('/') : item.request.url.raw || '';

            if (urlPart.includes('call-history/v1/calls')) {
                console.log(`Found: ${currentPath}`);
                console.log(`Method: ${item.request.method}`);
                console.log(`URL: ${urlPart}`);
                console.log('Query Params:', JSON.stringify(item.request.url.query, null, 2));
            }
        }

        if (item.item) {
            findItems(item.item, currentPath);
        }
    });
}

findItems(json.item);
