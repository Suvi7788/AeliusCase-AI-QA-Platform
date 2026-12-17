import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase } from './client.js';

const { config } = loadConfig();
ensureDataDirs(config);
const { sqlite } = openDatabase(config.dbFile);
const tables = sqlite.prepare("select name from sqlite_master where type='table' order by name").all() as { name: string }[];
console.log(`Database ready at ${config.dbFile}`);
console.log(`Tables: ${tables.map((t) => t.name).join(', ')}`);
sqlite.close();
