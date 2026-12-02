import { getProductPackingMasterFromDB } from "../../interfaces/db/processing-plant/product-packing-master.js";

export const getProductPackingMaster = async (req, res) => {
    try {
        const { packing_type, grade, quality, pack_size } = req.query;

        const filters = {};
        if (packing_type) filters.packing_type = packing_type;
        if (grade) filters.grade = grade;
        if (quality) filters.quality = quality;
        if (pack_size) filters.pack_size = pack_size;

        const result = await getProductPackingMasterFromDB(filters);

        return res.status(200).json({
            success: true,
            data: result,
            count: result.length
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            error: error.message || "Internal server error"
        });
    }
};
