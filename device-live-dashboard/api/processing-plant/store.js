import { getStores } from '../../interfaces/db/store.js';

export const getStoresandplants = async (req, res) => {
    try {
        const { is_store, is_processing_plant } = req.query;

        const stores = await getStores(
            is_store !== undefined ? Number(is_store) : undefined,
            is_processing_plant !== undefined ? Number(is_processing_plant) : undefined
        );

        res.status(200).json(stores);

    } catch (error) {
        res.status(500).json({
            error: 'Internal server error',
            details: error.message
        });
    }
};
