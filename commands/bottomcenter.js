const positionCommand = require('../services/positionCommand');

module.exports = positionCommand({
    name: 'bottomcenter',
    aliases: ['bc'],
    messages: {
        onlyMods: 'widget.bottomOnlyMods',
        saved: 'widget.bottomSaved',
        permission: 'widget.bottomPermission',
        missing: 'widget.bottomMissing'
    }
});
