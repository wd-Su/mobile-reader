'use strict';

window.readerAssistantHistory = (() => {
  let connection;

  function database() {
    if (connection) return connection;
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open('reader-assistant', 1);
      request.onupgradeneeded = () => {
        const sessions = request.result.createObjectStore('sessions', {keyPath: 'id'});
        sessions.createIndex('bookId', 'bookId');
        const turns = request.result.createObjectStore('turns', {keyPath: 'id'});
        turns.createIndex('sessionId', 'sessionId');
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = null; };
        resolve(db);
      };
    }).catch(error => { connection = null; throw error; });
    return connection;
  }

  function result(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function write(operation) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['sessions', 'turns'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('会话未保存'));
      operation(tx.objectStore('sessions'), tx.objectStore('turns'));
    });
  }

  async function list(location) {
    if (!location?.id) return [];
    const db = await database();
    const index = db.transaction('sessions').objectStore('sessions').index('bookId');
    const ids = [...new Set([location.id, ...(location.legacyIds || [])])];
    const batches = await Promise.all(ids.map(id => result(index.getAll(id))));
    return batches.flat().sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async function getTurns(sessionId) {
    const db = await database();
    const index = db.transaction('turns').objectStore('turns').index('sessionId');
    return (await result(index.getAll(sessionId))).sort((a, b) => a.order - b.order);
  }

  function startTurn(session, turn) {
    return write((sessions, turns) => { sessions.put(session); turns.put(turn); });
  }

  function bindRecord(record, location) {
    const old = record?.source.location;
    if (!old || !location?.sha256) return;
    if (old.sha256 ? old.sha256 !== location.sha256 : !(location.legacyIds || []).includes(old.id)) return;
    record.bookId = location.id;
    record.source.location = {...old, id: location.id, sha256: location.sha256,
      legacyIds: [...new Set([...(old.legacyIds || []), ...(location.legacyIds || [])])]};
  }

  function bindBook(location) {
    return write(sessions => {
      const index = sessions.index('bookId');
      for (const id of new Set(location.legacyIds || [])) {
        if (id === location.id) continue;
        const request = index.openCursor(IDBKeyRange.only(id));
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          const record = cursor.value;
          bindRecord(record, location);
          if (record.bookId === location.id) cursor.update(record);
          cursor.continue();
        };
      }
    });
  }

  function finishTurn(turn) {
    return write((_sessions, turns) => {
      const existing = turns.get(turn.id);
      existing.onsuccess = () => {
        if (existing.result?.requestId === turn.requestId) turns.put(turn);
      };
    });
  }

  function remove(sessionId) {
    return write((sessions, turns) => {
      sessions.delete(sessionId);
      const cursor = turns.index('sessionId').openKeyCursor(IDBKeyRange.only(sessionId));
      cursor.onsuccess = () => {
        const key = cursor.result;
        if (key) { turns.delete(key.primaryKey); key.continue(); }
      };
    });
  }

  return {list, getTurns, startTurn, finishTurn, remove, bindRecord, bindBook};
})();
