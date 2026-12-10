import 'dotenv/config';
import 'reflect-metadata';
import mongoose from 'mongoose';

import { config } from '../src/config/config';
import { UserModel } from '../src/core/user';
import { UserRole } from '../src/core/user/enums/UserRole';

async function grantAdmin() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error('Usage: npm run admin:grant --workspace backend -- user@example.com');
  if (!config.mongoUri) throw new Error('MONGODB_URI is required');
  try {
    await mongoose.connect(config.mongoUri);
    const user = await UserModel.findOneAndUpdate(
      { email, isBlocked: { $ne: true } },
      { $set: { role: UserRole.ADMIN } },
      { new: true, runValidators: true }
    );
    if (!user) throw new Error('Active account not found; register the account first');
    console.log(`Administrator role granted to ${user.email}`);
  } finally {
    await mongoose.disconnect();
  }
}

grantAdmin().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Could not grant administrator role');
  process.exitCode = 1;
});
