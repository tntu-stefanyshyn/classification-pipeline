import { Types } from 'mongoose';

import { User, UserModel } from '../../../core/user';
import { UserRole } from '../../../core/user/enums/UserRole';
import { ForbiddenError } from '../../auth/classes/ForbiddenError';

/** Account administration does not grant access to another researcher's data. */
export class UserManagement {
  async list(actor: User): Promise<User[]> {
    this.requireAdministrator(actor);
    return UserModel.find().sort({ email: 1, _id: 1 });
  }

  async setBlocked(actor: User, _id: string, isBlocked: boolean): Promise<User> {
    this.requireAdministrator(actor);
    if (isBlocked && actor._id.equals(_id)) {
      throw new Error('You cannot block your own account');
    }
    return this.update(_id, { isBlocked });
  }

  async changeRole(actor: User, _id: string, role: UserRole): Promise<User> {
    this.requireAdministrator(actor);
    if (!Object.values(UserRole).includes(role)) throw new Error('Invalid user role');
    if (actor._id.equals(_id) && role !== UserRole.ADMIN) {
      throw new Error('You cannot remove your own administrator role');
    }
    return this.update(_id, { role });
  }

  private requireAdministrator(actor: User): void {
    if (actor.isBlocked || actor.role !== UserRole.ADMIN) throw new ForbiddenError();
  }

  private async update(
    _id: string,
    fields: Partial<Pick<User, 'isBlocked' | 'role'>>
  ): Promise<User> {
    if (!Types.ObjectId.isValid(_id)) throw new Error('User not found');
    const user = await UserModel.findByIdAndUpdate(
      _id,
      { $set: fields },
      { new: true, runValidators: true }
    );
    if (!user) throw new Error('User not found');
    return user;
  }
}
