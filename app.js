require('dotenv').config({ quiet: true });

var express = require('express');
var path = require('path');
var cookieParser = require('cookie-parser');
var logger = require('morgan');
var helmet = require('helmet');

var indexRouter = require('./routes/index');
var usersRouter = require('./routes/users');
var authRouter = require('./routes/auth');
var gameRouter = require('./routes/game');
var catalogRouter = require('./routes/catalog');
var missionsRouter = require('./routes/missions');
var chatRouter = require('./routes/chat');
var statisticsRouter = require('./routes/statistics');
var transfersRouter = require('./routes/transfers');
var adminChatRouter = require('./routes/adminChat');
var adminSettingsRouter = require('./routes/adminSettings');

var app = express();

app.use(helmet());
app.use(logger('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/', indexRouter);
app.use('/users', usersRouter);
app.use('/api/auth', authRouter);
app.use('/api/game', gameRouter);
app.use('/api/catalog', catalogRouter);
app.use('/api/missions', missionsRouter);
app.use('/api/chat', chatRouter);
app.use('/api/statistics', statisticsRouter);
app.use('/api/transfers', transfersRouter);
app.use('/api/admin/chat', adminChatRouter);
app.use('/api/admin/settings', adminSettingsRouter);

module.exports = app;
