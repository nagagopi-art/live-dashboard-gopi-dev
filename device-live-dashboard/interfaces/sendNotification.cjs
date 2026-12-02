
// const admin = require('firebase-admin');
// // Initialize Firebase Admin SDK.  Replace with your service account key path.
// const serviceAccount = require('../.firebase-service-account.json'); //Make sure this file is secure!
// admin.initializeApp({
//   credential: admin.credential.cert(serviceAccount),
//   databaseURL: "https://nextvue-6cbda.firebaseio.com" // Replace with your project's database URL
// });

const libphonenumber = require('google-libphonenumber');
// const { te } = require('date-fns/locale');

// const messaging = admin.messaging();

// async function sendNotificationToTopic(topic, notificationData) {
//   try {
//     const message = {
//       notification: {
//         title: notificationData.title,
//         body: notificationData.body,
//       },
//       //Optional data payload for specific app logic
//       data: notificationData.data || {},
//       topic: topic,
//       android: {
//         notification: {
//           //Optional Android-specific notification settings
//           //e.g.,  clickAction: 'YOUR_ACTIVITY'
//         }
//       },
//       apns: {
//         payload: {
//           aps: {
//             //Optional iOS-specific notification settings
//             //e.g., category: 'YOUR_CATEGORY'
//           }
//         }
//       },
//       webpush: {
//         fcmOptions: {
//           // Optional web-specific notification settings
//           //e.g., link: 'https://www.yourwebsite.com'
//         }
//       }

//     };


//     const response = await messaging.send(message);
//     console.log('Successfully sent message:', response);
//   } catch (error) {
//     console.error('Error sending message:', error);
//   }
// }


const sendWhatsAappAlert = async (phoneNumber, message, url, bodyValues, templateName) => {
  try {
    if (!phoneNumber) {
      return "invalid phone number";
    }
    const phoneNumberUtil = libphonenumber.PhoneNumberUtil.getInstance();
    const parsedPhoneNumber = phoneNumberUtil.parse(phoneNumber);
    const countryCode = parsedPhoneNumber.getCountryCode();
    const number = parsedPhoneNumber.getNationalNumber();
    if (!countryCode || !number) {
      return `${phoneNumber} invalid phone number`;
    }
    // .cjs file importing an ESM module - has to be a dynamic import.
    const { enqueueWhatsAppMessage } = await import('./whatsapp-queue.js');
    const result = await enqueueWhatsAppMessage({
      provider: 'aquaexchange',
      phoneNumber: `+${countryCode}${number.toString()}`,
      templateName,
      message,
      url,
      bodyValues,
      source: 'sendWhatsAappAlert'
    });

    return result.queued ? `${phoneNumber} queued` : `${phoneNumber} not queued ${result.reason}`;
  } catch (error) {
    console.log(`Message failed to send tostatus ${phoneNumber} status error ${error.message}`);
    return `${phoneNumber} error ${error.message}`;
  }
}

module.exports = {
  // sendNotificationToTopic,
  sendWhatsAappAlert
}