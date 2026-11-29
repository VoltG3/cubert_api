var test = require('node:test');
var assert = require('node:assert/strict');
var { createHealingItemService } = require('../services/healingItemService');

function createDatabase() {
  var state = {
    wallets: new Map([['1', 100], ['2', 100]]),
    inventory: new Map(),
    receipts: new Map(),
    claims: new Map(),
    items: new Map([
      ['apple', { price: 5, healAmount: 5 }],
      ['medkit', { price: 50, healAmount: 50 }]
    ])
  };

  function inventoryRows(userId) {
    return Array.from(state.inventory.entries()).filter(function(entry) { return entry[0].startsWith(String(userId) + ':'); })
      .map(function(entry) { return { itemKey: entry[0].slice(String(userId).length + 1), quantity: entry[1] }; });
  }

  async function execute(sql, params) {
    params = params || [];
    if (sql.includes('FROM player_healing_inventory')) return [inventoryRows(params[0]).sort(function(left, right) { return left.itemKey.localeCompare(right.itemKey); })];
    if (sql.includes('FROM world_healing_item_claims')) {
      var claim = state.claims.get(params[0] + ':' + params[1]);
      return [claim ? [{ userId: claim.userId, itemKey: claim.itemKey }] : []];
    }
    throw new Error('Unexpected non-transaction query: ' + sql);
  }

  var database = {
    execute: execute,
    getConnection: async function() {
      var snapshot;
      return {
        beginTransaction: async function() {
          snapshot = {
            wallets: new Map(state.wallets),
            inventory: new Map(state.inventory),
            receipts: new Map(state.receipts),
            claims: new Map(state.claims)
          };
        },
        commit: async function() { snapshot = null; },
        rollback: async function() {
          if (!snapshot) return;
          state.wallets = snapshot.wallets;
          state.inventory = snapshot.inventory;
          state.receipts = snapshot.receipts;
          state.claims = snapshot.claims;
          snapshot = null;
        },
        release: function() {},
        execute: async function(sql, params) {
          params = params || [];
          if (sql.startsWith('SELECT item_key AS itemKey, quantity FROM player_healing_inventory')) {
            return [inventoryRows(params[0]).sort(function(left, right) { return left.itemKey.localeCompare(right.itemKey); })];
          }
          if (sql.startsWith('INSERT IGNORE INTO player_wallets')) {
            if (!state.wallets.has(String(params[0]))) state.wallets.set(String(params[0]), 0);
            return [{ affectedRows: 0 }];
          }
          if (sql.startsWith('SELECT balance FROM player_wallets')) return [[{ balance: state.wallets.get(String(params[0])) || 0 }]];
          if (sql.includes('FROM healing_item_transactions') && sql.startsWith('SELECT')) {
            var receipt = state.receipts.get(String(params[0]) + ':' + params[1]);
            return [receipt ? [{ action: receipt.action, itemKey: receipt.itemKey, quantity: receipt.quantity, responseJson: receipt.response }] : []];
          }
          if (sql.includes('FROM healing_items')) {
            var item = state.items.get(params[0]);
            return [item ? [{ price: item.price, healAmount: item.healAmount }] : []];
          }
          if (sql.startsWith('INSERT INTO player_healing_inventory')) {
            var inventoryKey = String(params[0]) + ':' + params[1];
            state.inventory.set(inventoryKey, (state.inventory.get(inventoryKey) || 0) + (params[2] === undefined ? 1 : Number(params[2])));
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE player_wallets')) {
            var balance = state.wallets.get(String(params[1])) || 0;
            if (balance < params[2]) return [{ affectedRows: 0 }];
            state.wallets.set(String(params[1]), balance - params[0]);
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('INSERT IGNORE INTO player_statistics')) return [{ affectedRows: 0 }];
          if (sql.startsWith('UPDATE player_statistics')) return [{ affectedRows: 1 }];
          if (sql.startsWith('INSERT INTO healing_item_transactions')) {
            state.receipts.set(String(params[0]) + ':' + params[1], {
              action: params[2], itemKey: params[3], quantity: Number(params[4]), response: JSON.parse(params[6])
            });
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('SELECT quantity FROM player_healing_inventory')) {
            var stock = state.inventory.get(String(params[0]) + ':' + params[1]);
            return [stock ? [{ quantity: stock }] : []];
          }
          if (sql.startsWith('DELETE FROM player_healing_inventory')) {
            state.inventory.delete(String(params[0]) + ':' + params[1]);
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE player_healing_inventory')) {
            state.inventory.set(String(params[1]) + ':' + params[2], Number(params[0]));
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE healing_item_transactions')) {
            var existing = state.receipts.get(String(params[1]) + ':' + params[2]);
            existing.response = JSON.parse(params[0]);
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('INSERT INTO world_healing_item_claims')) {
            var claimKey = params[0] + ':' + params[1];
            if (state.claims.has(claimKey)) {
              var duplicate = new Error('duplicate claim');
              duplicate.code = 'ER_DUP_ENTRY';
              throw duplicate;
            }
            state.claims.set(claimKey, { userId: String(params[2]), itemKey: params[3] });
            return [{ affectedRows: 1 }];
          }
          throw new Error('Unexpected transaction query: ' + sql);
        }
      };
    }
  };
  return { database: database, state: state };
}

test('purchase debits Duckcoins and updates item stock once for idempotent requests', async function() {
  var setup = createDatabase();
  var service = createHealingItemService(setup.database);
  var first = await service.purchase(1, 'apple', 2, 'purchase-0001');
  assert.equal(first.balance, 90);
  assert.deepEqual(first.inventory, [{ itemKey: 'apple', quantity: 2 }]);
  var retry = await service.purchase(1, 'apple', 2, 'purchase-0001');
  assert.equal(retry.duplicate, true);
  assert.equal(setup.state.wallets.get('1'), 90);
  await assert.rejects(service.purchase(1, 'apple', 1, 'purchase-0001'), function(error) { return error.status === 409; });
});

test('insufficient funds roll back without changing wallet or stock', async function() {
  var setup = createDatabase();
  var service = createHealingItemService(setup.database);
  await assert.rejects(service.purchase(1, 'medkit', 3, 'purchase-0002'), function(error) { return error.status === 409; });
  assert.equal(setup.state.wallets.get('1'), 100);
  assert.equal(setup.state.inventory.size, 0);
  assert.equal(setup.state.receipts.size, 0);
});

test('consume is authenticated-stock based, idempotent, and removes empty inventory rows', async function() {
  var setup = createDatabase();
  var service = createHealingItemService(setup.database);
  await service.purchase(1, 'apple', 2, 'purchase-0003');
  var first = await service.consume(1, 'apple', 'consume-0001');
  assert.equal(first.quantity, 1);
  assert.equal(first.healAmount, 5);
  var retry = await service.consume(1, 'apple', 'consume-0001');
  assert.equal(retry.duplicate, true);
  assert.equal((await service.getInventory(1))[0].quantity, 1);
  var last = await service.consume(1, 'apple', 'consume-0002');
  assert.equal(last.quantity, 0);
  assert.deepEqual(await service.getInventory(1), []);
  await assert.rejects(service.consume(1, 'apple', 'consume-0003'), function(error) { return error.status === 409; });
});

test('world pickup claims are unique and cannot award the same generated item to another account', async function() {
  var setup = createDatabase();
  var service = createHealingItemService(setup.database);
  var worldId = '11111111-1111-4111-8111-111111111111';
  var first = await service.claim(1, worldId, 'generated:apple:1', 'apple');
  assert.deepEqual(first.inventory, [{ itemKey: 'apple', quantity: 1 }]);
  var duplicate = await service.claim(2, worldId, 'generated:apple:1', 'apple');
  assert.equal(duplicate.alreadyCollected, true);
  assert.equal(duplicate.collectorId, '1');
  assert.deepEqual(await service.getInventory(2), []);
});

test('Arena consume receipt can persist its confirmed HP result for reconnect replays', async function() {
  var setup = createDatabase();
  var service = createHealingItemService(setup.database);
  await service.purchase(1, 'apple', 1, 'purchase-0004');
  var consumed = await service.consume(1, 'apple', 'consume-0004');
  await service.recordArenaResult(1, 'consume-0004', { eventId: 'consume-0004', hp: 100, maxHp: 100, hpRevision: 2 });
  var replay = await service.consume(1, 'apple', 'consume-0004');
  assert.equal(replay.duplicate, true);
  assert.equal(replay.arenaResult.hp, 100);
  assert.deepEqual(await service.getInventory(1), []);
  assert.equal(consumed.healAmount, 5);
});