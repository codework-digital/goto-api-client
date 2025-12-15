const fs = require('fs');

const collection = JSON.parse(fs.readFileSync('GoToConnect.postman_collection.json', 'utf8'));

function traverse(item, parentPath = '') {
    if (item.request) {
        const urlObj = item.request.url;
        const urlPath = urlObj.path ? urlObj.path.join('/') : urlObj;

        console.log(`${item.request.method} ${urlPath} - ${item.name}`);
        if (item.request.description) {
            const desc = typeof item.request.description === 'string' ? item.request.description : item.request.description.content;
            if (desc) {
                const scopes = desc.match(/`[^`]+`/g);
                if (scopes) {
                    console.log('   Scopes:', scopes.join(', '));
                }
            }
        }
    } else if (item.item) {
        item.item.forEach(subItem => traverse(subItem, parentPath + '/' + item.name));
    }
}

traverse(collection);
