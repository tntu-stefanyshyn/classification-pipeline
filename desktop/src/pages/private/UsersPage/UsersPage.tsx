import type { FC } from 'react';
import {
  UsersPage as UsersPageView,
  type UsersPageProps,
} from '../../../components/pages/UsersPage';

const UsersPage: FC<UsersPageProps> = (props) => <UsersPageView {...props} />;

export default UsersPage;
