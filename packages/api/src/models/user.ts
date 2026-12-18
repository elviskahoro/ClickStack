import {
  ONBOARDING_TASK_IDS,
  type OnboardingData,
} from '@hyperdx/common-utils/dist/types';
// @ts-expect-error don't install the @types for this package, as it conflicts with mongoose
import passportLocalMongoose from '@hyperdx/passport-local-mongoose';
import mongoose, { Schema } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';

type ObjectId = mongoose.Types.ObjectId;

export interface IUser {
  _id: ObjectId;
  accessKey: string;
  createdAt: Date;
  email: string;
  name: string;
  // Optional for docs predating this field; the `me` route defaults it.
  onboardingData?: OnboardingData;
  // A service account: no sign-in, not listed as a team member.
  isVirtual: boolean;
  // Set only on virtual users backing an org API key, whose accessKey holds the
  // key's SHA-256. createdBy is what marks a virtual user as one.
  expiresAt?: Date | null;
  lastUsedAt?: Date | null;
  revokedAt?: Date | null;
  createdBy?: ObjectId;
  team: ObjectId;
}

export type UserDocument = mongoose.HydratedDocument<IUser>;

const UserSchema = new Schema(
  {
    name: String,
    email: {
      type: String,
      required: true,
    },
    team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team' },
    accessKey: {
      type: String,
      default: function genUUID() {
        return uuidv4();
      },
    },
    isVirtual: {
      type: Boolean,
      default: false,
    },
    expiresAt: Date,
    lastUsedAt: Date,
    revokedAt: Date,
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    onboardingData: {
      type: new Schema<OnboardingData>(
        {
          completedTasks: {
            type: [String],
            enum: ONBOARDING_TASK_IDS,
            default: [],
          },
          isDismissed: { type: Boolean, default: false },
        },
        { _id: false },
      ),
      default: () => ({ completedTasks: [], isDismissed: false }),
    },
  },
  {
    timestamps: true,
  },
);

UserSchema.virtual('hasPasswordAuth').get(function (this: IUser) {
  return true;
});

UserSchema.plugin(passportLocalMongoose, {
  usernameField: 'email',
  usernameLowerCase: true,
  usernameCaseInsensitive: true,
});

UserSchema.index({ email: 1 }, { unique: true });
UserSchema.index({ accessKey: 1 }, { unique: true });

const User = mongoose.model<IUser>('User', UserSchema);

// Statics added at runtime by the passport-local-mongoose plugin; the package
// ships no types we can install without conflicting with mongoose.
type PassportLocalStatics = {
  authenticate: (...args: any[]) => any;
  register: (...args: any[]) => any;
};

const hasPassportLocalStatics = (
  model: object,
): model is typeof User & PassportLocalStatics =>
  'authenticate' in model &&
  typeof model.authenticate === 'function' &&
  'register' in model &&
  typeof model.register === 'function';

export function getPassportUserModel() {
  if (!hasPassportLocalStatics(User)) {
    throw new Error('passport-local-mongoose plugin is not applied to User');
  }
  return User;
}

export default User;
