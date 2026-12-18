import 'fake-indexeddb/auto';
import { afterEach } from 'vitest';
import { resetDBConnection, DB_NAME } from '../src/db/db';

afterEach(async () => {
  await resetDBConnection();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
});
