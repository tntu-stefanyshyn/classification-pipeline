import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import React from 'react';
import {
  createUseStateStub,
  findElement,
  findElements,
  getElementName,
  loadFreshModule,
  stubResolvedModule,
} from './testUtils';
import { getMessages } from '../src/i18n';

test('only administrators have the users navigation entry', (t) => {
  const file = path.resolve(__dirname, '../src/components/layout/AppSidebar/AppSidebar.js');
  stubResolvedModule(t, file, '../../../i18n', {
    useI18n: () => ({ locale: 'uk', setLocale: () => undefined, messages: getMessages('uk') }),
  });
  stubResolvedModule(t, file, 'react-router-dom', {
    NavLink: function NavLink(props: any) {
      return React.createElement('a', props);
    },
  });
  const { default: Sidebar } = loadFreshModule<any>(file);
  const props = { theme: 'light', onToggleTheme: () => undefined };
  for (const [isAdmin, expected] of [
    [true, 1],
    [false, 0],
  ] as const) {
    const tree = Sidebar({ ...props, isAdmin });
    const links = findElements(tree, (element) => element.props.to === '/app/users');
    assert.equal(links.length, expected);
  }
});

const pageFile = path.resolve(__dirname, '../src/components/pages/UsersPage/UsersPage.js');
const active = {
  _id: 'researcher',
  name: 'Researcher',
  email: 'researcher@example.com',
  role: 'RESEARCHER',
  isBlocked: false,
};
const blocked = { ...active, _id: 'blocked', isBlocked: true };

const setupPage = (
  t: any,
  pending: any = null,
  mutate: (options: any) => Promise<unknown> = async () => ({})
) => {
  const state = createUseStateStub([pending, false, null, false]);
  stubResolvedModule(t, pageFile, 'react', {
    ...React,
    useState: state.useState,
    useMemo: (factory: () => unknown) => factory(),
    useRef: () => ({ current: false }),
  });
  stubResolvedModule(t, pageFile, '../../../i18n', {
    useI18n: () => ({ messages: getMessages('uk') }),
  });
  stubResolvedModule(t, pageFile, '../../../contexts/CurrentUserContext', {
    useCurrentUser: () => ({ _id: 'admin', role: 'ADMIN' }),
  });
  const calls: any[] = [];
  const mutation = (kind: string) => async (options: any) => {
    calls.push({ kind, ...options });
    return mutate(options);
  };
  stubResolvedModule(t, pageFile, './graphql', {
    useUsersQuery: () => ({
      data: { users: [active, blocked] },
      loading: false,
      refetch: async () => undefined,
    }),
    useBlockUserMutation: () => [mutation('block')],
    useUnblockUserMutation: () => [mutation('unblock')],
    useChangeUserRoleMutation: () => [mutation('role')],
  });
  const { default: Page } = loadFreshModule<any>(pageFile);
  const tree = Page({ onLogout: () => undefined });
  return { tree, state, calls };
};

test('account row actions follow status and protect the current administrator', (t) => {
  const { tree, state } = setupPage(t);
  const table = findElement(tree, (element) => getElementName(element) === 'DataTable')!;
  const column = table.props.columns.find((value: any) => value.id === 'actions');
  for (const [user, kind] of [
    [active, 'block'],
    [blocked, 'unblock'],
  ] as const) {
    const cell = column.cell({ row: { original: user } });
    const buttons = findElements(cell, (element) => element.type === 'button');
    buttons[0].props.onClick();
    assert.deepEqual(state.values[0], { kind, user, role: 'RESEARCHER' });
    buttons[1].props.onClick();
    assert.deepEqual(state.values[0], { kind: 'role', user, role: 'RESEARCHER' });
  }
  const selfCell = column.cell({ row: { original: { ...active, _id: 'admin', role: 'ADMIN' } } });
  assert.ok(
    findElements(selfCell, (element) => element.type === 'button').every(
      (button) => button.props.disabled
    )
  );
});

for (const kind of ['block', 'unblock', 'role']) {
  test(`confirming ${kind} sends the selected account and closes on success`, async (t) => {
    const pending = { kind, user: active, role: 'ADMIN' };
    let resolve: (() => void) | undefined;
    const result = new Promise<void>((done) => {
      resolve = done;
    });
    const { tree, state, calls } = setupPage(t, pending, () => result);
    const modal = findElement(tree, (element) => getElementName(element) === 'Modal')!;
    const confirm = findElements(modal.props.footer, (element) => element.type === 'button')[1];
    const first = confirm.props.onClick();
    await confirm.props.onClick();
    modal.props.onClose();
    assert.equal(calls.length, 1);
    assert.equal(state.values[0], pending);
    assert.equal(state.values[1], true);
    assert.deepEqual(calls[0], {
      kind,
      variables: kind === 'role' ? { _id: 'researcher', role: 'ADMIN' } : { _id: 'researcher' },
    });
    resolve!();
    await first;
    assert.equal(state.values[0], null);
    assert.equal(state.values[1], false);
    assert.equal(state.values[3], true);
  });
}

test('a failed mutation keeps the selected account open and shows an error', async (t) => {
  const pending = { kind: 'role', user: active, role: 'ADMIN' };
  const { tree, state } = setupPage(t, pending, async () => {
    throw new Error('offline');
  });
  const modal = findElement(tree, (element) => getElementName(element) === 'Modal')!;
  await findElements(modal.props.footer, (element) => element.type === 'button')[1].props.onClick();
  assert.equal(state.values[0], pending);
  assert.equal(state.values[1], false);
  assert.equal(state.values[2], getMessages('uk').usersPage.saveFailed);
  assert.equal(state.values[3], false);
});
