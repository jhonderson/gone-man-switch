const usersService = require('../services/users');

/**
 * The session is stored in a cookie, so it needs to be compared with the database in
 * case the user was deleted or its role changed after logging in
 */
const refreshSession = async (req, res, next) => {
  if (req.session.loggedin) {
    const user = await usersService.getUser(req.session.userId);
    if (!user) {
      req.session = {};
    } else if (user.role != req.session.role || user.username != req.session.username) {
      req.session.role = user.role;
      req.session.username = user.username;
    }
  }
  next();
}

const addUserInformationToResponseLocals = async (req, res, next) => {
  if (req.session.loggedin) {
    res.locals.loggedin = true;
    res.locals.userId = req.session.userId;
    res.locals.username = req.session.username;
    res.locals.role = req.session.role;
  } else {
    res.locals.loggedin = false;
  }
  next();
}

const requireLoggedIn = async (req, res, next) => {
  if (req.session.loggedin) {
    next();
  } else {
    res.redirect('/account/login');
  }
}

const requireAdminRole = async (req, res, next) => {
  if (!req.session.loggedin) {
    res.redirect('/account/login');
  } else if (req.session.role == 'ADMIN') {
    next();
  } else {
    res.status(401).render('error', { title: 'Unauthorized', message: 'Only ADMIN users have access to this resource' });
  }
}

module.exports = {
  refreshSession,
  addUserInformationToResponseLocals,
  requireLoggedIn,
  requireAdminRole
}
