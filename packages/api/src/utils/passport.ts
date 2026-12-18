import passport from 'passport';
import { Strategy as LocalStrategy } from 'passport-local';

import { findUserById } from '@/controllers/user';
import type { UserDocument } from '@/models/user';
import { getPassportUserModel } from '@/models/user';

import logger from './logger';

passport.serializeUser(function (user, done) {
  done(
    null,
    typeof user === 'object' && user !== null && '_id' in user
      ? user._id
      : undefined,
  );
});

passport.deserializeUser(function (id: string, done) {
  findUserById(id)
    .then(user => {
      // A session can never belong to a service account.
      if (user == null || user.isVirtual) {
        // The session outlived the user, e.g. the account was deleted. That is
        // not a server fault, and reporting it as one turned every request
        // still carrying the cookie into a 500, public routes included, so the
        // browser could not even reach the login page. `false` is passport's
        // "no such user" signal: the request continues unauthenticated.
        return done(null, false);
      }
      done(null, user as UserDocument);
    })
    .catch(done);
});

// Use local passport strategy via passport-local-mongoose plugin
const passportLocalMongooseAuthenticate = getPassportUserModel().authenticate();

passport.use(
  new LocalStrategy(
    {
      usernameField: 'email',
    },
    async function (username, password, done) {
      try {
        const { user, error } = await passportLocalMongooseAuthenticate(
          username,
          password,
        );
        if (user?.isVirtual) {
          logger.info({
            message: `Login for "${username}" rejected, service account`,
            type: 'user_login',
            authType: 'password',
          });
          return done(null, false);
        }
        if (error) {
          logger.info({
            message: `Login for "${username}" failed, ${error}"`,
            type: 'user_login',
            authType: 'password',
          });
        }
        return done(null, user, error);
      } catch (err) {
        logger.error({ err, username }, 'Login failed with error');
        return done(err);
      }
    },
  ),
);

export default passport;
