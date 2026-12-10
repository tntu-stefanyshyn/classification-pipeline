import assert from 'node:assert/strict';
import { test } from 'node:test';
import jwt from 'jsonwebtoken';

import { buildAppSchema } from '../../../schema';
import { config } from '../../../config/config';
import { UserModel } from '../../../core/user';
import { createGraphqlContext, executeGraphql } from '../../../test/graphqlTestUtils';
import { stub } from '../../../test/testUtils';

test('account management denies researchers and exposes legacy account defaults', async (t) => {
  const schema = buildAppSchema();
  const researcher = new UserModel({ email: 'researcher@example.com', passwordHash: 'hash' });
  stub(t, UserModel as unknown as Record<string, unknown>, 'findById', async () => researcher);
  const token = jwt.sign({ sub: researcher._id.toString() }, config.jwtSecret);
  const context = createGraphqlContext({
    req: { headers: { authorization: `Bearer ${token}` } } as any,
  });
  const me = await executeGraphql(schema, '{ me { role isBlocked } }', { context });
  assert.equal(me.errors, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(me.data)), {
    me: { role: 'RESEARCHER', isBlocked: false },
  });
  const denied = await executeGraphql(schema, '{ users { _id } }', { context });
  assert.equal(denied.errors?.[0].extensions.code, 'FORBIDDEN');
});

test('anonymous account management is unauthenticated', async () => {
  const result = await executeGraphql(buildAppSchema(), '{ users { _id } }');
  assert.equal(result.errors?.[0].extensions.code, 'UNAUTHENTICATED');
});

test('researchers, blocked administrators and service tokens cannot mutate accounts', async (t) => {
  const schema = buildAppSchema();
  const actor = new UserModel({ email: 'researcher@example.com', passwordHash: 'hash' });
  stub(t, UserModel as unknown as Record<string, unknown>, 'findById', async () => actor);
  stub(t, UserModel as unknown as Record<string, unknown>, 'findByIdAndUpdate', async () =>
    assert.fail('unauthorized write')
  );
  const token = jwt.sign({ sub: actor._id.toString() }, config.jwtSecret);
  const userContext = createGraphqlContext({
    req: { headers: { authorization: `Bearer ${token}` } } as any,
  });
  for (const operation of ['blockUser', 'unblockUser', 'changeUserRole']) {
    const args = operation === 'changeUserRole' ? ', role: ADMIN' : '';
    const source = `mutation { ${operation}(_id: "507f1f77bcf86cd799439011"${args}) { _id } }`;
    const researcherResult = await executeGraphql(schema, source, { context: userContext });
    assert.equal(researcherResult.errors?.[0].extensions.code, 'FORBIDDEN');
    actor.set({ role: 'ADMIN', isBlocked: true });
    const blockedResult = await executeGraphql(schema, source, { context: userContext });
    assert.equal(blockedResult.errors?.[0].extensions.code, 'UNAUTHENTICATED');
    actor.set({ role: 'RESEARCHER', isBlocked: false });
    const context = createGraphqlContext({
      req: { headers: { authorization: 'Bearer service-token' } } as any,
    });
    const serviceResult = await executeGraphql(schema, source, { context });
    assert.equal(serviceResult.errors?.[0].extensions.code, 'UNAUTHENTICATED');
  }
});

test('administrators list accounts, change their state and role, but cannot lock themselves out', async (t) => {
  const schema = buildAppSchema();
  const admin = new UserModel({ email: 'admin@example.com', passwordHash: 'hash', role: 'ADMIN' });
  const target = new UserModel({ email: 'target@example.com', passwordHash: 'hash' });
  stub(t, UserModel as unknown as Record<string, unknown>, 'findById', async () => admin);
  stub(t, UserModel as unknown as Record<string, unknown>, 'find', () => ({
    sort: async () => [admin, target],
  }));
  let updates = 0;
  stub(
    t,
    UserModel as unknown as Record<string, unknown>,
    'findByIdAndUpdate',
    async (id: string, update: any) => {
      updates++;
      const user = id.toLowerCase() === target._id.toString() ? target : admin;
      user.set(update.$set);
      return user;
    }
  );
  const token = jwt.sign({ sub: admin._id.toString() }, config.jwtSecret);
  const context = createGraphqlContext({
    req: { headers: { authorization: `Bearer ${token}` } } as any,
  });
  const list = await executeGraphql(schema, '{ users { email role isBlocked } }', { context });
  assert.equal(list.errors, undefined);
  assert.equal((list.data?.users as any[]).length, 2);
  for (const [operation, args, expected] of [
    ['blockUser', '', { role: 'RESEARCHER', isBlocked: true }],
    ['unblockUser', '', { role: 'RESEARCHER', isBlocked: false }],
    ['changeUserRole', ', role: ADMIN', { role: 'ADMIN', isBlocked: false }],
  ] as const) {
    const result = await executeGraphql(
      schema,
      `mutation { ${operation}(_id: "${target._id}"${args}) { role isBlocked } }`,
      { context }
    );
    assert.equal(result.errors, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(result.data?.[operation])), expected);
  }
  for (const operation of [
    `blockUser(_id: "${admin._id}")`,
    `blockUser(_id: "${admin._id.toString().toUpperCase()}")`,
    `changeUserRole(_id: "${admin._id}", role: RESEARCHER)`,
    `changeUserRole(_id: "${admin._id.toString().toUpperCase()}", role: RESEARCHER)`,
    'blockUser(_id: "invalid")',
  ]) {
    const result = await executeGraphql(schema, `mutation { ${operation} { _id } }`, { context });
    assert.ok(result.errors?.length);
  }
  assert.equal(updates, 3);
});
