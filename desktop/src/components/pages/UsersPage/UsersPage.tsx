import { useMemo, useRef, useState, type FC } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { AuthLayout } from '../../layout/AuthLayout';
import { DataTable } from '../../ui/DataTable';
import { Modal } from '../../ui/Modal';
import { useCurrentUser } from '../../../contexts/CurrentUserContext';
import { UserRole } from '../../../graphql/types.generated';
import { useI18n } from '../../../i18n';
import {
  useUsersQuery,
  useBlockUserMutation,
  useUnblockUserMutation,
  useChangeUserRoleMutation,
} from './graphql';
import type { PendingUserAction, UserRow, UsersPageProps } from './UsersPage.types';

const UsersPage: FC<UsersPageProps> = ({ onLogout }) => {
  const { messages } = useI18n();
  const copy = messages.usersPage;
  const currentUser = useCurrentUser();
  const { data, loading, error, refetch } = useUsersQuery({ fetchPolicy: 'cache-and-network' });
  const [blockUser] = useBlockUserMutation();
  const [unblockUser] = useUnblockUserMutation();
  const [changeRole] = useChangeUserRoleMutation();
  const [pending, setPending] = useState<PendingUserAction | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const inFlight = useRef(false);

  const openAction = (user: UserRow, kind: PendingUserAction['kind']) => {
    setActionError(null);
    setSaved(false);
    setPending({ user, kind, role: user.role });
  };

  const closeAction = () => {
    if (!inFlight.current) setPending(null);
  };

  const confirmAction = async () => {
    if (!pending || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setActionError(null);
    try {
      const variables = { _id: pending.user._id };
      if (pending.kind === 'role') {
        await changeRole({ variables: { ...variables, role: pending.role } });
      } else if (pending.kind === 'block') {
        await blockUser({ variables });
      } else {
        await unblockUser({ variables });
      }
      // Mutation fields update the normalized User objects in the users query.
      setPending(null);
      setSaved(true);
    } catch {
      setActionError(copy.saveFailed);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const columns = useMemo<ColumnDef<UserRow>[]>(
    () => [
      {
        header: copy.columns.name,
        accessorKey: 'name',
        cell: ({ row }) => <span className="item-title">{row.original.name || '—'}</span>,
      },
      { header: copy.columns.email, accessorKey: 'email' },
      {
        header: copy.columns.role,
        accessorKey: 'role',
        cell: ({ row }) => copy.roles[row.original.role],
      },
      {
        header: copy.columns.status,
        accessorKey: 'isBlocked',
        cell: ({ row }) => (
          <span
            className={`status-pill ${row.original.isBlocked ? 'status-failed' : 'status-ready'}`}
          >
            {row.original.isBlocked ? copy.blocked : copy.active}
          </span>
        ),
      },
      {
        id: 'actions',
        header: copy.columns.actions,
        cell: ({ row }) => {
          const user = row.original;
          const isSelf = user._id === currentUser?._id;
          const stateAction = user.isBlocked ? copy.unblock : copy.block;
          return (
            <div className="table-actions">
              <button
                className="btn ghost small icon"
                type="button"
                aria-label={`${stateAction}: ${user.email}`}
                title={isSelf ? copy.selfProtected : stateAction}
                disabled={saving || isSelf}
                onClick={() => openAction(user, user.isBlocked ? 'unblock' : 'block')}
              >
                <svg
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  focusable="false"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="5" y="10" width="14" height="11" rx="2" />
                  <path d={user.isBlocked ? 'M9 10V6a4 4 0 0 1 8 0' : 'M8 10V6a4 4 0 0 1 8 0v4'} />
                  <path d="M12 14v3" />
                </svg>
              </button>
              <button
                className="btn ghost small icon"
                type="button"
                aria-label={`${copy.changeRole}: ${user.email}`}
                title={isSelf ? copy.selfProtected : copy.changeRole}
                disabled={saving || isSelf}
                onClick={() => openAction(user, 'role')}
              >
                <svg
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  focusable="false"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="9" cy="7" r="4" />
                  <path d="M2 21v-3a7 7 0 0 1 10-6M15 15l3-3 3 3M18 12v9" />
                </svg>
              </button>
            </div>
          );
        },
      },
    ],
    [copy, currentUser?._id, saving]
  );

  const dialogTitle =
    pending?.kind === 'role'
      ? copy.changeRole
      : pending?.kind === 'unblock'
        ? copy.unblock
        : copy.block;

  return (
    <AuthLayout
      title={copy.title}
      subtitle={copy.subtitle}
      badge={copy.badge}
      onLogout={onLogout}
      actions={
        <button
          className="btn ghost"
          type="button"
          disabled={loading || saving}
          onClick={() => {
            refetch().catch(() => undefined);
          }}
        >
          {messages.common.refresh}
        </button>
      }
    >
      <section className="card data-card">
        <header className="card-head">
          <div>
            <h3>{copy.listTitle}</h3>
            <p className="muted">{copy.listHint}</p>
          </div>
        </header>
        <div className="table-status" aria-live="polite">
          {error && (
            <p className="error" role="alert">
              {copy.loadFailed}
            </p>
          )}
          {saved && <p role="status">{copy.saved}</p>}
        </div>
        <DataTable
          data={data?.users ?? []}
          columns={columns}
          getRowId={(user) => user._id}
          emptyMessage={loading ? messages.common.loading : error ? copy.loadFailed : copy.empty}
          pageSize={10}
          pageSizeOptions={[5, 10, 20]}
        />
      </section>
      <Modal
        open={pending !== null}
        title={dialogTitle}
        onClose={closeAction}
        footer={
          <div className="actions">
            <button className="btn ghost" type="button" disabled={saving} onClick={closeAction}>
              {messages.common.cancel}
            </button>
            <button
              className="btn primary"
              type="button"
              disabled={saving || (pending?.kind === 'role' && pending.role === pending.user.role)}
              onClick={confirmAction}
            >
              {saving
                ? messages.common.loading
                : pending?.kind === 'role'
                  ? messages.common.save
                  : dialogTitle}
            </button>
          </div>
        }
      >
        {pending && (
          <>
            <p className="item-title">{pending.user.name || pending.user.email}</p>
            {pending.user.name && <p className="muted">{pending.user.email}</p>}
            {pending.kind === 'role' ? (
              <div className="form-group">
                <label htmlFor="account-role">{copy.columns.role}</label>
                <select
                  id="account-role"
                  value={pending.role}
                  disabled={saving}
                  onChange={(event) => {
                    const role = event.target.value;
                    if (role === UserRole.ADMIN || role === UserRole.RESEARCHER)
                      setPending({ ...pending, role });
                  }}
                >
                  <option value={UserRole.RESEARCHER}>{copy.roles.RESEARCHER}</option>
                  <option value={UserRole.ADMIN}>{copy.roles.ADMIN}</option>
                </select>
                <p className="muted">{copy.roleHint}</p>
              </div>
            ) : (
              <p>{pending.kind === 'block' ? copy.blockConfirm : copy.unblockConfirm}</p>
            )}
            {actionError && (
              <p className="error" role="alert">
                {actionError}
              </p>
            )}
          </>
        )}
      </Modal>
    </AuthLayout>
  );
};

export default UsersPage;
