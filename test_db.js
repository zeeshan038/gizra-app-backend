const { Client } = require('pg');
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('Set DATABASE_URL before running this script.');
  process.exit(1);
}
// Same server, maintenance database
const adminUrl = () => {
  const url = new URL(databaseUrl);
  url.pathname = '/postgres';
  return url.toString();
};
const client = new Client({
  connectionString: databaseUrl
});

async function fixDb() {
  try {
    await client.connect();
    console.log('Connected to gizra_db!');
    await client.query('GRANT ALL ON SCHEMA public TO postgres;');
    console.log('Successfully granted privileges on public schema.');
  } catch (error) {
    if (error.code === '3D000') {
      console.log('Database gizra_db does not exist. Creating it...');
      const adminClient = new Client({
        connectionString: adminUrl()
      });
      await adminClient.connect();
      await adminClient.query('CREATE DATABASE gizra_db;');
      console.log('Created gizra_db!');
      await adminClient.end();
      
      // Connect to the new DB to grant permissions
      await client.connect();
      await client.query('GRANT ALL ON SCHEMA public TO postgres;');
      console.log('Granted permissions to newly created gizra_db.');
    } else {
      console.error('Failed with error:', error);
    }
  } finally {
    try { await client.end(); } catch (e) {}
  }
}

fixDb();
