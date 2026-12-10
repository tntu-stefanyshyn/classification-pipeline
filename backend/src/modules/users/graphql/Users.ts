import { Arg, Ctx, ID, Mutation, Query, Resolver } from 'type-graphql';
import type { Request } from 'express';

import { User } from '../../../core/user';
import { UserRole } from '../../../core/user/enums/UserRole';
import { AuthFlow } from '../../auth/services/AuthFlow';
import { UserManagement } from '../services/UserManagement';

const auth = new AuthFlow();
const management = new UserManagement();

@Resolver()
export class Users {
  @Query(() => [User], { description: 'Lists accounts, roles and status. Administrators only.' })
  async users(@Ctx('req') req: Request): Promise<User[]> {
    return management.list(await auth.me(req));
  }

  @Mutation(() => User, { description: 'Blocks account access. Administrators only.' })
  async blockUser(@Arg('_id', () => ID) _id: string, @Ctx('req') req: Request): Promise<User> {
    return management.setBlocked(await auth.me(req), _id, true);
  }

  @Mutation(() => User, { description: 'Restores account access. Administrators only.' })
  async unblockUser(@Arg('_id', () => ID) _id: string, @Ctx('req') req: Request): Promise<User> {
    return management.setBlocked(await auth.me(req), _id, false);
  }

  @Mutation(() => User, { description: 'Changes an account role. Administrators only.' })
  async changeUserRole(
    @Arg('_id', () => ID) _id: string,
    @Arg('role', () => UserRole) role: UserRole,
    @Ctx('req') req: Request
  ): Promise<User> {
    return management.changeRole(await auth.me(req), _id, role);
  }
}
