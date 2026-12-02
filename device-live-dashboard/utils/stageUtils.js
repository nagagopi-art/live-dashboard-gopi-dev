// Stage progression mapping
const STAGE_TO_DOC = {
    'N3': 0,
    'N6-Z1': 1,
    'Z1': 2,
    'Z2': 3,
    'Z3': 4,
    'M1': 5,
    'M2': 6,
    'M3': 7,
    'MPL': 8,
    'PL1': 9,
    'PL2': 10,
    'PL3': 11,
    'PL4': 12,
    'PL5': 13,
    'PL6': 14,
    'PL7': 15,
    'PL8': 16,
    'PL9': 17,
    'PL10': 18,
    'PL11': 19,
    'PL12': 20,
    'PL13': 21,
    'PL14': 22
};

const DOC_TO_STAGE = [
    'N3', 'N6-Z1', 'Z1', 'Z2', 'Z3', 'M1', 'M2', 'M3', 'MPL',
    'PL1', 'PL2', 'PL3', 'PL4', 'PL5', 'PL6', 'PL7', 'PL8', 'PL9',
    'PL10', 'PL11', 'PL12', 'PL13', 'PL14'
];

/**
 * Calculates the current stage based on initial stage and days elapsed
 * @param {string} initialStage - The initial stage (e.g., 'N3', 'Z1', 'PL1')
 * @param {number} daysElapsed - Number of days since initial stage
 * @returns {string} The current stage
 */
function calculateCurrentStage(initialStage, daysElapsed) {
    if (!initialStage) return 'N3';

    // Fallback to the original calculation if no source stages provided
    if (daysElapsed !== undefined && daysElapsed >= 0) {
        const initialDoc = STAGE_TO_DOC[initialStage] || 0;
        const currentDoc = Math.min(initialDoc + daysElapsed, 22);
        return DOC_TO_STAGE[currentDoc] || 'PL14';
    }

    return initialStage || 'N3';
}

/**
 * Helper function to get the current stage for an NRT tank
 * @param {string} initialStage - The tank's current stage
 * @param {string} stockingDate - The tank's stocking date
 * @param {Array} sourceTanks - Array of source tanks with their stocking stages and dates
 * @returns {string} The current stage
 */
function getNRTStage(initialStage, stockingDate, sourceTanks = []) {
    if (!sourceTanks || sourceTanks.length === 0) {
        return calculateCurrentStage(initialStage, 0);
    }

    // Extract source stages with their dates
    const sourceStages = sourceTanks.map(tank => ({
        stockingStage: tank.stockingStage,
        stockingDate: tank.stockingDate
    }));

    return calculateCurrentStage(initialStage, 0, sourceStages);
}

export {
    calculateCurrentStage,
    getNRTStage,
    STAGE_TO_DOC,
    DOC_TO_STAGE
};
