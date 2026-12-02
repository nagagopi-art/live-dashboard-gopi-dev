// import express from 'express';
// const { Router } = express;
// import { logger } from '../../interfaces/logger.js';
// import {
//     getDisplayDeviceProfilesByClientIdFromDBController,
//     getRolesByClientIdFromDBController,
//     getDisplayDeviceProfileFromDBController,
//     getFarmNodesByUserIdController,
//     getFarmCropsByFarmIdController,
//     createRoleController,
//     assignUserToRoleController,
//     deleteRoleController,
//     getFarmsByDisplayDeviceIdFromDBController,
//     assignFarmsToUserController,
//     assignPondsToUserFarmController,
//     assignSectorsToUserFarmController,
//     assignDisplayDeviceToUserController,
//     assignDeviceAccessToUserController,
//     attachClientToUserController,
//     createUserWithRelationsController,
//     createScreensController,
//     getScreensController,
//     updateScreenByIdController,
//     deleteScreenByIdController,
//     deleteUserByIdController,
//     updateUserRelationsController,
//     updateRoleNameController
// } from '../../interfaces/db/device.js';

// const router = Router();

// router.get('/user-wise-profiles/:clientId', getDisplayDeviceProfilesByClientIdFromDBController);
// router.get('/get-roles/:clientId', getRolesByClientIdFromDBController);
// router.get('/display-device-profile/:displayDeviceId', getDisplayDeviceProfileFromDBController);
// router.get('/user-farms/:userId', getFarmNodesByUserIdController);
// router.get('/farm-crops/:farmId', getFarmCropsByFarmIdController);
// router.post('/create-role', createRoleController);
// router.post('/roles/assign', assignUserToRoleController);
// router.delete('/delete-roles/:clientId/:roleId', deleteRoleController);
// router.get('/get-farms/:displayDeviceId', getFarmsByDisplayDeviceIdFromDBController);
// router.post('/farms/assign', assignFarmsToUserController);
// router.post('/user-farm-ponds/assign', assignPondsToUserFarmController);
// router.post('/user-farm-sectors/assign', assignSectorsToUserFarmController);
// router.post('/display-device/assign', assignDisplayDeviceToUserController);
// router.post('/user-device-access/assign', assignDeviceAccessToUserController);
// router.post('/client/attach-user', attachClientToUserController);
// router.post('/create-user', createUserWithRelationsController);
// router.post('/create-screens', createScreensController);
// router.get('/get-screens', getScreensController);
// router.put('/update-screen', updateScreenByIdController);
// router.delete('/delete-screen/:id', deleteScreenByIdController);
// router.delete('/delete-user/:clientId/:id', deleteUserByIdController);
// // router.post('/assign-actions', assignActionsToRoleController);
// router.put('/user-update', updateUserRelationsController);
// router.put('/update-role-name/:roleId', updateRoleNameController);

// export default router;
