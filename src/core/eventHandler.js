const fs = require('fs');
const path = require('path');

const registeredClients = new WeakSet();

function registerEvents(client, eventsDir = path.join(__dirname, '..', 'events'), context = {}) {
  if (registeredClients.has(client)) {
    return 0;
  }
  registeredClients.add(client);

  let count = 0;
  const eventFiles = fs.readdirSync(eventsDir).filter(file => file.endsWith('.js'));

  for (const file of eventFiles) {
    const filePath = path.join(eventsDir, file);
    const event = require(filePath);
    if (!event?.name || typeof event.execute !== 'function') continue;

    if (event.once) {
      client.once(event.name, (...args) => event.execute(...args, client, context));
    } else {
      client.on(event.name, (...args) => event.execute(...args, client, context));
    }
    count += 1;
  }

  return count;
}

module.exports = {
  registerEvents
};
