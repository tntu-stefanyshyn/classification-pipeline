import type { UserRole } from '../../../graphql/types.generated';
import type { UsersQuery } from './graphql';

export type UsersPageProps = {
  onLogout: () => void;
};

export type UserRow = UsersQuery['users'][number];

export type PendingUserAction = {
  kind: 'block' | 'unblock' | 'role';
  user: UserRow;
  role: UserRole;
};
