// Balance reminders: on the 1st of every month (and when the admin taps
// "Remind"), each café with something pending is told — in the app and by
// email — what it owes DineVerse or what DineVerse will send it.
const db = require('../config/database');
const logger = require('../utils/logger');
const { notify } = require('./notificationService');
const balance = require('./balance');

async function remindBalances(io, cafeIds = null) {
  const list = (await balance.balances(db, cafeIds)).filter((b) => Math.abs(b.net) >= 1);
  for (const b of list) {
    const amt = `₹${Math.abs(b.net).toFixed(2)}`;
    await notify(io, b.cafe_id, b.email, b.net > 0
      ? { type: 'balance_due', title: `DineVerse balance: ${amt} to pay`,
          body: 'Open Billing to pay by UPI, then tap "I\'ve paid". Details of every order are listed there.', email: true }
      : { type: 'balance_credit', title: `DineVerse will pay you ${amt}`,
          body: b.upi_id ? `It will be sent to your UPI ${b.upi_id}.` : 'Add your UPI ID in Profile so we can send it.', email: true }
    ).catch((err) => logger.warn('balance reminder for %s failed: %s', b.cafe_id, err.message));
  }
  if (io && list.length) {
    io.to('admin_room').emit('balance_reminders', list.map((b) => ({ cafe_id: b.cafe_id, name: b.name, net: b.net })));
  }
  logger.info('Balance reminders sent: %d cafés', list.length);
  return list.length;
}

module.exports = { remindBalances };
