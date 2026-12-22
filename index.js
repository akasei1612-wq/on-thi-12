require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
const path = require('path');
const fs = require('fs');

// ==========================================
// CẤU HÌNH & NẠP FONT CHỮ VIỆT HÓA BẰNG BUFFER
// ==========================================
try {
    const fontPath = path.join(__dirname, 'fonts', 'svnarial.ttf'); 
    if (fs.existsSync(fontPath)) {
        const fontBuffer = fs.readFileSync(fontPath);
        GlobalFonts.register(fontBuffer, 'FontVietHoa');
        console.log('✅ [FONT SYSTEM] Đã nạp font chữ Việt hóa thành công!');
    } else {
        console.log('❌ [FONT SYSTEM] Không tìm thấy file font tại: ./fonts/svnarial.ttf');
    }
} catch (error) {
    console.error('❌ [FONT SYSTEM] Lỗi nạp font hệ thống:', error);
}

const getFont = (size, style = 'normal') => {
    return `${style} ${size}px "FontVietHoa"`;
};

// ==========================================
// KHỞI TẠO DATABASE BẰNG JSON
// ==========================================
const { QuickDB, JSONDriver } = require('quick.db');
const jsonDriver = new JSONDriver(path.join(__dirname, 'json.sqlite'));
const db = new QuickDB({ driver: jsonDriver }); 

// ==========================================
// KHỞI TẠO CLIENT BOT DISCORD
// ==========================================
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers
    ]
});

const CONFIG = {
    TOKEN: process.env.DISCORD_TOKEN, 
    BASE_XP_PER_MESSAGE: 15,
    COOLDOWN_XP: 5000, 
    SHOP_RESET_INTERVAL: 300000 // 5 phút (300,000 ms)
};

let shopStock = {};
let nextShopResetTime = Date.now() + CONFIG.SHOP_RESET_INTERVAL;
let isCountingDown = false;
let activeShopMessage = null;
let shopUpdateInterval = null;

const SHOP_DATA = {
    consumables: [
        { id: 'lottery_ticket', name: 'Vé Số Thời Không', price: 250, emoji: '🎫', type: 'use', desc: 'Quay số may mắn nhận tới 1000 Xu [Giới hạn mua: 5 lần]' },
        { id: 'healing_potion', name: 'Thuốc Hồi Phục', price: 200, emoji: '🧪', type: 'use', desc: 'Truyền năng lượng: Hồi 5 năng lượng/giây trong 10 giây (Tổng +50)' },
        { id: 'luck_potion', name: 'Thuốc May Mắn', price: 400, emoji: '🍀', type: 'use', desc: 'Nhân đôi (X2) tiền chat trong 5 phút' },
        { id: 'multiplier_potion', name: 'Tinh Hoa Nhân Điểm', price: 750, emoji: '⭐', type: 'use', desc: 'Nhân ba (X3) tiền chat trong 5 phút' },
        { id: 'cooldown_potion', name: 'Nước Thần Cooldown', price: 1000, emoji: '⚡', type: 'use', desc: 'Giảm cooldown chat xuống còn 1 giây trong 7 phút' },
        { id: 'thief_glove', name: 'Găng Tay Đạo Tặc', price: 800, emoji: '🧤', type: 'use', desc: 'Trang bị găng tay lẻn đi cướp Tiền hoặc EXP từ Hổ Thương Gia' },
        { id: 'shield_orb', name: 'Hộ Vệ Tinh Cầu', price: 2000, emoji: '🔮', type: 'equip', desc: 'Bảo hiểm vĩnh viễn, không lo bị phạt khi trộm hụt [Mua tối đa: 1]' },
        { id: 'forget_elixir', name: 'Thuốc Lú Thời Không', price: 100000, emoji: '🍶', type: 'use', desc: 'Trùng sinh: Cấp về 1, Tiền về 0. Tăng vĩnh viễn X5 Tiền & X2 EXP chat [Tối đa 5 lần]' },
        { id: 'space_box', name: 'Hộp Quà Không Gian', price: 450, emoji: '🎁', type: 'use', desc: 'Mở ngẫu nhiên vật phẩm trong Shop [Giới hạn mua: 5 lần]' },
        { id: 'golden_key', name: 'Chìa Khóa Hoàng Kim', price: 1500, emoji: '🔑', type: 'equip', desc: 'Đổi danh hiệu VIP vĩnh viễn trên ảnh Profile' }
    ],
    roles: [
        { id: 'custom_role_item', name: 'Role Màu Tùy Chỉnh', price: 50000, emoji: '🎨', desc: 'Quyền năng tự tạo 1 danh hiệu mang tên và màu sắc riêng của chính bạn!' }
    ]
};

async function initUser(userId) {
    let user = await db.get(`user_${userId}`);
    if (!user) {
        user = { 
            xp: 0, level: 1, points: 500, lastXpTime: 0, inventory: [], equipped: null, 
            buffX: 1, buffXTime: 0, buffFast: 0, hasShield: false, 
            energy: 100, used_forget_elixir_count: 0
        };
        await db.set(`user_${userId}`, user);
    }
    // Đảm bảo các mảng và giá trị mặc định luôn tồn tại nếu nâng cấp phiên bản
    if (!user.inventory) user.inventory = [];
    if (user.hasShield === undefined) user.hasShield = false;
    if (user.energy === undefined) user.energy = 100;
    if (user.used_forget_elixir_count === undefined) user.used_forget_elixir_count = 0;
    return user;
}

function rerollShopStock() {
    SHOP_DATA.consumables.forEach(item => {
        if (['forget_elixir', 'lottery_ticket', 'space_box', 'shield_orb', 'golden_key'].includes(item.id)) {
            shopStock[item.id] = Infinity;
        } else {
            shopStock[item.id] = Math.floor(Math.random() * 6) + 5; 
        }
    });

    nextShopResetTime = Date.now() + CONFIG.SHOP_RESET_INTERVAL;
    isCountingDown = false;
    
    if (activeShopMessage && activeShopMessage.message) {
        startShopLiveLoop(activeShopMessage.message, activeShopMessage.category, activeShopMessage.page);
    }
}
rerollShopStock();

const drawRoundRect = (ctx, x, y, w, h, r) => {
    ctx.beginPath(); ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
};

async function sendLevelUpImage(guild, user, oldLevel, newLevel) {
    const levelChannelId = await db.get('channel_level');
    if (!levelChannelId) return;
    const channel = client.channels.cache.get(levelChannelId);
    if (!channel) return;
    try {
        let customName = user.username;
        try {
            const member = await guild.members.fetch(user.id);
            if (member) customName = member.displayName; 
        } catch (e) {}

        const canvas = createCanvas(650, 190); const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#0f1012'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#1b1c1e'; drawRoundRect(ctx, 15, 15, canvas.width - 30, canvas.height - 30, 16); ctx.fill();
        let grad = ctx.createLinearGradient(0, 0, 450, 0); grad.addColorStop(0, 'rgba(0, 255, 170, 0.12)'); grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = grad; drawRoundRect(ctx, 15, 15, canvas.width - 30, canvas.height - 30, 16); ctx.fill();
        try {
            const avatarImg = await loadImage(user.displayAvatarURL({ extension: 'png', size: 128 }));
            ctx.save(); ctx.beginPath(); ctx.arc(85, 95, 45, 0, Math.PI * 2, true); ctx.clip(); ctx.drawImage(avatarImg, 40, 50, 90, 90); ctx.restore();
            ctx.strokeStyle = '#00ffaa'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(85, 95, 46, 0, Math.PI * 2, true); ctx.stroke();
        } catch (e) { ctx.fillStyle = '#3f4248'; ctx.beginPath(); ctx.arc(85, 95, 45, 0, Math.PI * 2, true); ctx.fill(); }
        ctx.fillStyle = '#ffffff'; ctx.font = getFont(24, 'bold'); ctx.fillText(customName, 160, 68);
        ctx.fillStyle = '#a3a6ac'; ctx.font = getFont(14); ctx.fillText('Thăng tiến cảnh giới thành công!', 160, 96);
        ctx.fillStyle = '#e3e6e8'; ctx.font = getFont(15, 'bold'); ctx.fillText('CẤP:', 160, 138);
        ctx.fillStyle = '#a3a6ac'; ctx.font = getFont(17, 'bold'); ctx.fillText(`Lvl ${oldLevel}`, 220, 139);
        ctx.fillStyle = '#00ffaa'; ctx.font = getFont(16, 'bold'); ctx.fillText('>>', 290, 138);
        ctx.fillStyle = '#00aaff'; ctx.font = getFont(20, 'bold'); ctx.fillText(`Lvl ${newLevel}`, 330, 140);
        await channel.send({ content: `✨ Chúc mừng tinh tú **${user}** vừa thăng cấp!`, files: [new AttachmentBuilder(canvas.toBuffer('image/png'), { name: 'levelup.png' })] });
    } catch (err) { console.error("Lỗi vẽ Canvas Level Up:", err); }
}

// ==========================================
// VÒNG LẶP HỆ THỐNG SHOP (TỰ ĐỘNG ĐẾM NGƯỢC)
// ==========================================
setInterval(async () => {
    const autoChannelId = await db.get('channel_auto');
    if (!autoChannelId) return;
    const timeLeft = Math.ceil((nextShopResetTime - Date.now()) / 1000);

    if (timeLeft === 10 && !isCountingDown) {
        isCountingDown = true;
        if (shopUpdateInterval) {
            clearInterval(shopUpdateInterval);
            shopUpdateInterval = null;
        }

        const channel = client.channels.cache.get(autoChannelId);
        if (channel) {
            try {
                let currentSec = 10;
                const countdownMsg = await channel.send(`⏳ **Hổ Thương Gia đang soạn hàng... Cập nhập hàng hóa sau ${currentSec} giây!**`);
                
                const countdownInterval = setInterval(async () => {
                    currentSec--;
                    if (currentSec > 0) {
                        await countdownMsg.edit(`⏳ **Hổ Thương Gia đang soạn hàng... Cập nhập hàng hóa sau ${currentSec} giây!**`).catch(() => clearInterval(countdownInterval));
                    } else {
                        clearInterval(countdownInterval);
                        await countdownMsg.edit(`🔄 **[SHOP RESET]** Tiệm tạp hóa thời không đã cập nhật kiện hàng mới! Nhập \`!shop\` để mua sắm ngay!`).catch(console.error);
                        rerollShopStock();
                    }
                }, 1000);
            } catch (err) { console.error(err); rerollShopStock(); }
        } else { rerollShopStock(); }
    } else if (timeLeft <= 0 && !isCountingDown) { rerollShopStock(); }
}, 1000);

setInterval(async () => {
    const autoChannelId = await db.get('channel_auto');
    if (!autoChannelId) return;
    const channel = client.channels.cache.get(autoChannelId);
    if (!channel) return;
    try {
        const messages = await channel.messages.fetch({ limit: 100 });
        if (messages.size > 0) {
            await channel.bulkDelete(messages, true);
            const infoMsg = await channel.send('🧹 *Kênh auto shop đã được tự động dọn sạch tin nhắn cũ sau 30 phút để giữ không gian gọn gàng!*');
            setTimeout(() => infoMsg.delete().catch(() => {}), 10000);
        }
    } catch (err) { console.error('❌ Lỗi dọn dẹp tin nhắn kênh Auto Shop:', err); }
}, 1800000);

// ==========================================
// CÁC HÀM XỬ LÝ LOGIC PHỤ TRỢ & VẬT PHẨM
// ==========================================
function findItem(search) {
    return SHOP_DATA.consumables.find(i => i.id === search || i.name.toLowerCase() === search.toLowerCase() || i.name.toLowerCase().includes(search.toLowerCase()))
        || SHOP_DATA.roles.find(i => i.id === search);
}

async function startHealingPotionEffect(userId) {
    let secondsPassed = 0;
    const intervalId = setInterval(async () => {
        let userData = await db.get(`user_${userId}`);
        if (userData && userData.energy < 100) {
            userData.energy = Math.min(100, userData.energy + 5);
            await db.set(`user_${userId}`, userData);
        }
        secondsPassed++;
        if (secondsPassed >= 10) clearInterval(intervalId);
    }, 1000);
}

// LOGIC HOÀN CHỈNH CHO TẤT CẢ VẬT PHẨM (KHÔNG BỊ TRỐNG EMBED)
async function executeItemEffects(itemId, userData, userId) {
    const useEmbed = new EmbedBuilder().setColor('#00ffcc');
    const now = Date.now();
    
    if (itemId === 'lottery_ticket') {
        const rand = Math.random();
        let reward = rand > 0.96 ? 1000 : rand > 0.6 ? 300 : Math.floor(Math.random() * 40);
        userData.points += reward;
        useEmbed.setTitle('🎫 Kết quả Vé Số').setDescription(`🎉 Bản vẽ may mắn mở ra! Bạn nhận được **+${reward} xu**!`);
    } else if (itemId === 'healing_potion') {
        await startHealingPotionEffect(userId);
        useEmbed.setColor('#2ecc71').setTitle('🧪 Thuốc Hồi Phục').setDescription(`⚡ Dòng chảy sinh mệnh kích hoạt: Hồi vĩnh viễn **+5 Năng lượng/giây** trong **10 giây** (Tổng +50)`);
    } else if (itemId === 'luck_potion') {
        userData.buffX = 2; userData.buffXTime = now + 300000;
        useEmbed.setTitle('🍀 Thuốc May Mắn').setDescription(`**Hiệu ứng:** Được thần tài chúc phúc, **X2** tiền kiếm từ chat trong **5 phút** tiếp theo.`);
    } else if (itemId === 'multiplier_potion') {
        userData.buffX = 3; userData.buffXTime = now + 300000;
        useEmbed.setTitle('⭐ Tinh Hoa Nhân Điểm').setDescription(`**Hiệu ứng:** Thể chất thần thánh, nhận điểm chat **X3** trong vòng **5 phút**.`);
    } else if (itemId === 'cooldown_potion') {
        userData.buffFast = now + 420000;
        useEmbed.setTitle('⚡ Nước Thần Cooldown').setDescription(`**Hiệu ứng:** Kích tốc thần hồn, thời gian chờ hồi điểm chat giảm còn **1 giây** trong **7 phút**!`);
    } else if (itemId === 'thief_glove') {
        // HOÀN THÀNH CHỨC NĂNG CƯỚP ĐỒ CỦA GĂNG TAY ĐẠO TẶC
        const successChance = Math.random();
        if (successChance > 0.4) { // 60% tỉ lệ thành công
            const stealType = Math.random() > 0.5 ? 'money' : 'exp';
            if (stealType === 'money') {
                const stolenMoney = Math.floor(Math.random() * 150) + 50;
                userData.points += stolenMoney;
                useEmbed.setColor('#2ecc71').setTitle('🧤 Trộm Cắp Thành Công').setDescription(`💰 Bạn đã lẻn vào kho của Hổ Thương Gia và cuỗm mất **${stolenMoney} xu**!`);
            } else {
                const stolenExp = Math.floor(Math.random() * 80) + 40;
                userData.xp += stolenExp;
                useEmbed.setColor('#2ecc71').setTitle('🧤 Trộm Cắp Thành Công').setDescription(`✨ Bạn đã học lỏm bí kiếp của Hổ Thương Gia, nhận ngay **+${stolenExp} XP**!`);
                
                const xpNeeded = userData.level * 100;
                if (userData.xp >= xpNeeded) {
                    userData.level += 1; userData.xp = 0; userData.points += 50;
                    useEmbed.addFields({ name: '📈 Đột Phá Cảnh Giới', value: `Chúc mừng bạn đã thăng lên **Cấp ${userData.level}** nhờ đi ăn trộm!` });
                }
            }
        } else { // 40% trộm hụt
            if (userData.hasShield) { // Có bảo hiểm
                useEmbed.setColor('#f1c40f').setTitle('🔮 Hộ Vệ Kích Hoạt').setDescription(`🚨 Bị Hổ Thương Gia phát hiện! Tuy nhiên **Hộ Vệ Tinh Cầu** đã phát nổ bảo vệ bạn, bạn trốn thoát an toàn và không bị phạt.`);
            } else { // Không có bảo hiểm -> Phạt nặng
                const penalty = Math.floor(userData.points * 0.1); // Phạt 10% tổng số tiền
                userData.points = Math.max(0, userData.points - penalty);
                useEmbed.setColor('#e74c3c').setTitle('🚨 Trộm Cắp Thất Bại').setDescription(`🐯 Bạn bị Hổ Thương Gia bắt sống tại trận! Hổ gia đã tịch thu **-${penalty.toLocaleString()} xu** của bạn làm tiền phạt.`);
            }
        }
    } else if (itemId === 'forget_elixir') {
        userData.used_forget_elixir_count++; userData.level = 1; userData.xp = 0; userData.points = 0;
        useEmbed.setColor('#9b59b6').setTitle(`🍶 Tái Sinh Linh Hồn (Lần ${userData.used_forget_elixir_count}/5)`).setDescription(`📉 Toàn bộ công lực biến mất: Cấp độ quay về **1**, ví tiền về **0** xu.\n⚡ **Ấn ký thiên phú:** Kích hoạt dòng máu trùng sinh vĩnh viễn: **X${userData.used_forget_elixir_count * 5} xu** và **X${userData.used_forget_elixir_count * 2} EXP** khi chat!`);
    } else if (itemId === 'space_box') {
        const randomItem = SHOP_DATA.consumables[Math.floor(Math.random() * SHOP_DATA.consumables.length)];
        userData.inventory.push(randomItem.id);
        useEmbed.setTitle('🎁 Mở Hộp Quà Không Gian').setDescription(`📦 Không gian vặn xoắn! Bạn nhận được ngẫu nhiên: **${randomItem.emoji} ${randomItem.name}**!`);
    } else if (itemId === 'golden_key') {
        userData.equipped = "VIP HOÀNG KIM";
        useEmbed.setColor('#f1c40f').setTitle('🔑 Chìa Khóa Hoàng Kim').setDescription(`✨ Kích hoạt tôn hiệu thành công! Thẻ danh hiệu trên hình Profile đã đổi thành **VIP HOÀNG KIM**!`);
    } else if (itemId === 'shield_orb') {
        userData.hasShield = true;
        useEmbed.setColor('#f1c40f').setTitle('🔮 Hộ Vệ Tinh Cầu').setDescription(`🛡️ Bảo hiểm vĩnh viễn đã được khắc lên linh hồn. Bạn sẽ không bị phạt tiền khi sử dụng Găng Tay Đạo Tặc trộm hụt!`);
    } else {
        useEmbed.setTitle('✨ Vật Phẩm Kì Lạ').setDescription(`Vật phẩm này đã phát sáng rồi biến mất mà không để lại dấu vết gì.`);
    }
    
    await db.set(`user_${userId}`, userData);
    return useEmbed;
}

function createShopEmbed(category, page = 1) {
    const items = SHOP_DATA[category] || [];
    const itemsPerPage = 4;
    const totalPages = Math.ceil(items.length / itemsPerPage) || 1;
    if (page > totalPages) page = totalPages;
    if (page < 1) page = 1;
    const startIndex = (page - 1) * itemsPerPage;
    const selectedItems = items.slice(startIndex, startIndex + itemsPerPage);

    // DÙNG CÔNG THỨC ROUND GIÂY ĐỂ TRÁNH LỆCH ĐỒNG HỒ DISCORD 11 TIẾNG
    let currentLiveTimestamp = Math.round(nextShopResetTime / 1000);
    if (currentLiveTimestamp < Math.round(Date.now() / 1000)) {
        currentLiveTimestamp = Math.round((Date.now() + CONFIG.SHOP_RESET_INTERVAL) / 1000);
    }

    const embed = new EmbedBuilder()
        .setColor('#2b2d31')
        .setTitle('🏪 Tiệm Tạp Hóa Thời Không của Hổ Thương Gia')
        .setDescription(`Danh mục: **${category === 'consumables' ? '🧪 Vật Phẩm Kì Bí' : '🎨 Danh Hiệu Quyền Lực'}**\n⏱️ Cập nhập hàng hóa: <t:${currentLiveTimestamp}:R>\n\nQuản lý/Sử dụng trong túi đồ: \`!bag\``);

    selectedItems.forEach(item => {
        const detail = item.desc ? `\n*${item.desc}*` : '';
        let stockDisplay = 'Vô hạn';
        if (category === 'consumables') {
            const currentStock = shopStock[item.id];
            stockDisplay = currentStock === Infinity ? 'Vô hạn' : (currentStock > 0 ? `${currentStock} món` : '❌ HẾT HÀNG');
        }
        embed.addFields({ name: `${item.emoji} ${item.name}`, value: `📦 Stock: **${stockDisplay}**\n💰 Giá: ${item.price.toLocaleString()} xu${detail}`, inline: true }, { name: '\u200B', value: '\u200B', inline: true });
    });
    embed.setFooter({ text: `Trang ${page} / ${totalPages}` });
    return { embed, totalPages, selectedItems };
}

function createShopComponents(category, page, totalPages, itemsOnPage) {
    const components = [];
    let buyRow = new ActionRowBuilder();
    itemsOnPage.forEach((item, index) => {
        if (index === 2) { components.push(buyRow); buyRow = new ActionRowBuilder(); }
        const isOutOfStock = (category === 'consumables' && shopStock[item.id] === 0);
        buyRow.addComponents(
            new ButtonBuilder().setCustomId(`shop_buy_${category}_[${item.id}]_${page}`)
                .setLabel(isOutOfStock ? `Món ${index + 1} [Hết]` : `Mua Món ${index + 1}`)
                .setStyle(isOutOfStock ? ButtonStyle.Danger : ButtonStyle.Success).setDisabled(isOutOfStock)
        );
    });
    if (buyRow.components.length > 0) components.push(buyRow);

    const navRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`shop_nav_first_${category}_${page}`).setEmoji('⏪').setStyle(ButtonStyle.Primary).setDisabled(page === 1),
        new ButtonBuilder().setCustomId(`shop_nav_prev_${category}_${page}`).setEmoji('◀').setStyle(ButtonStyle.Primary).setDisabled(page === 1),
        new ButtonBuilder().setCustomId(`shop_nav_next_${category}_${page}`).setEmoji('▶').setStyle(ButtonStyle.Primary).setDisabled(page === totalPages),
        new ButtonBuilder().setCustomId(`shop_nav_last_${category}_${page}`).setEmoji('⏩').setStyle(ButtonStyle.Primary).setDisabled(page === totalPages)
    );
    components.push(navRow);
    components.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder().setCustomId('shop_change_category').setPlaceholder('⭐ Chuyển đổi quầy hàng...')
            .addOptions([{ label: 'Quầy Vật Phẩm Tiêu Thụ', value: 'consumables', emoji: '🧪' }, { label: 'Quầy Bán Role Tùy Chỉnh', value: 'roles', emoji: '🎨' }])
    ));
    return components;
}

async function updateLiveShop(messageOrInteraction) {
    if (!activeShopMessage) return;
    const category = activeShopMessage.category;
    const page = activeShopMessage.page;
    const { embed, totalPages, selectedItems } = createShopEmbed(category, page);
    const components = createShopComponents(category, page, totalPages, selectedItems);

    try {
        if (messageOrInteraction.replied || messageOrInteraction.deferred) {
            await messageOrInteraction.editReply({ embeds: [embed], components: components });
        } else if (messageOrInteraction.edit) {
            await messageOrInteraction.edit({ embeds: [embed], components: components });
        }
    } catch (err) {
        if (shopUpdateInterval) clearInterval(shopUpdateInterval);
        shopUpdateInterval = null;
        activeShopMessage = null;
    }
}

function startShopLiveLoop(targetMessage, category, page) {
    if (shopUpdateInterval) clearInterval(shopUpdateInterval);
    activeShopMessage = { message: targetMessage, category: category, page: page };
    if (isCountingDown) return;

    shopUpdateInterval = setInterval(async () => {
        if (!activeShopMessage || !activeShopMessage.message) {
            if (shopUpdateInterval) clearInterval(shopUpdateInterval);
            return;
        }
        const timeLeft = Math.max(0, Math.ceil((nextShopResetTime - Date.now()) / 1000));
        if (timeLeft <= 10) {
            if (shopUpdateInterval) clearInterval(shopUpdateInterval);
            shopUpdateInterval = null;
            return;
        }
        await updateLiveShop(activeShopMessage.message).catch(() => {});
    }, 4000);
}

// ==========================================
// SỰ KIỆN: XỬ LÝ LỆNH CHAT COMMANDS (!COMMAND)
// ==========================================
client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.guild) return;
    const userId = message.author.id;
    const now = Date.now();
    const userData = await initUser(userId);

    const currentCooldown = (userData.buffFast > now) ? 1000 : CONFIG.COOLDOWN_XP;
    if (now - userData.lastXpTime > currentCooldown) {
        if (userData.energy > 0) {
            userData.energy--;
            let expGained = CONFIG.BASE_XP_PER_MESSAGE;
            if (userData.used_forget_elixir_count > 0) expGained *= (userData.used_forget_elixir_count * 2);
            userData.xp += expGained;

            let pointsGained = Math.floor(Math.random() * 5) + 5; 
            if (userData.buffXTime > now) pointsGained *= userData.buffX;
            if (userData.used_forget_elixir_count > 0) pointsGained *= (userData.used_forget_elixir_count * 5);
            
            userData.points += pointsGained;
            userData.lastXpTime = now;

            const xpNeeded = userData.level * 100;
            if (userData.xp >= xpNeeded) {
                const oldLevel = userData.level;
                userData.level += 1; userData.xp = 0; userData.points += 50;
                await sendLevelUpImage(message.guild, message.author, oldLevel, userData.level);
            }
            await db.set(`user_${userId}`, userData);
        }
    }

    const args = message.content.split(' ');
    const command = args[0].toLowerCase();

    if (['!givemoney', '!giveitem', '!setlevel'].includes(command)) {
        if (!message.member.permissions.has('Administrator')) return message.reply('❌ Quyền hạn Admin mới được kích hoạt chế độ Sandbox Dev!');
        const targetUser = message.mentions.users.first() || message.author;
        const targetData = await initUser(targetUser.id);

        if (command === '!givemoney') {
            const amount = parseInt(args[2]) || parseInt(args[1]) || 10000;
            targetData.points += amount;
            await db.set(`user_${targetUser.id}`, targetData);
            return message.reply(`🪙 **[ADMIN]** Đã thêm thành công **+${amount.toLocaleString()} xu** vào ví của **${targetUser.username}**.`);
        }
        if (command === '!giveitem') {
            const itemId = args[2] || args[1];
            const quantity = parseInt(args[3]) || 1;
            const item = findItem(itemId);
            if (!item) return message.reply(`❌ ID không đúng! Thử lại: \`luck_potion\`, \`thief_glove\`...`);
            for (let i = 0; i < quantity; i++) targetData.inventory.push(item.id);
            await db.set(`user_${targetUser.id}`, targetData);
            return message.reply(`🎒 **[ADMIN]** Đã chuyển vào túi đồ của **${targetUser.username}**: **x${quantity} ${item.name}**.`);
        }
        if (command === '!setlevel') {
            const level = parseInt(args[2]) || parseInt(args[1]) || 1;
            targetData.level = level; targetData.xp = 0;
            await db.set(`user_${targetUser.id}`, targetData);
            return message.reply(`📈 **[ADMIN]** Đã điều chỉnh cấp độ của **${targetUser.username}** thành **Cấp ${level}**.`);
        }
    }

    if (command === '!setchannel') {
        if (!message.member.permissions.has('Administrator')) return message.reply('❌ Bạn không có quyền!');
        const type = args[1]?.toLowerCase();
        if (!type || !['auto', 'level'].includes(type)) return message.reply('Cú pháp:\n• \`!setchannel auto\`\n• \`!setchannel level\`');
        if (type === 'auto') { await db.set('channel_auto', message.channel.id); return message.reply(`✅ Đã lưu kênh Auto Shop tại đây.`); }
        if (type === 'level') { await db.set('channel_level', message.channel.id); return message.reply(`✅ Đã lưu kênh thông báo Cảnh Giới tại đây.`); }
    }

    if (command === '!profile' || command === '!rank') {
        try {
            await message.channel.sendTyping();
            const targetUser = message.mentions.users.first() || message.author;
            let displayName = targetUser.username;
            try {
                const member = await message.guild.members.fetch(targetUser.id);
                if (member) displayName = member.displayName; 
            } catch (e) {}
            const targetData = await initUser(targetUser.id);

            const canvas = createCanvas(850, 280); const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#0f1012'; ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#1b1c1e'; drawRoundRect(ctx, 15, 15, canvas.width - 30, canvas.height - 30, 20); ctx.fill();
            try {
                const avatarImg = await loadImage(targetUser.displayAvatarURL({ extension: 'png', size: 256 }));
                ctx.save(); ctx.beginPath(); ctx.arc(100, 140, 65, 0, Math.PI * 2, true); ctx.clip(); ctx.drawImage(avatarImg, 35, 75, 130, 130); ctx.restore();
                ctx.strokeStyle = targetData.hasShield ? '#f1c40f' : '#00aaff'; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(100, 140, 66, 0, Math.PI * 2, true); ctx.stroke();
            } catch (e) { ctx.fillStyle = '#3f4248'; ctx.beginPath(); ctx.arc(100, 140, 65, 0, Math.PI * 2, true); ctx.fill(); }
            
            ctx.fillStyle = '#ffffff'; ctx.font = getFont(24, 'bold'); ctx.fillText(displayName, 200, 65); 
            ctx.fillStyle = targetData.equipped ? '#f1c40f' : '#00aaff'; ctx.font = getFont(14, 'bold'); ctx.fillText(targetData.equipped ? `${targetData.equipped}` : 'CƯ DÂN THỜI KHÔNG', 200, 92);
            
            ctx.fillStyle = '#a3a6ac'; ctx.font = getFont(15); ctx.fillText(`Cấp Độ:`, 200, 128);
            ctx.fillStyle = '#00ffaa'; ctx.font = getFont(18, 'bold'); ctx.fillText(`${targetData.level}`, 265, 129);
            ctx.fillStyle = '#a3a6ac'; ctx.font = getFont(15); ctx.fillText(`Ví Tiền:`, 330, 128);
            ctx.fillStyle = '#f1c40f'; ctx.font = getFont(18, 'bold'); ctx.fillText(`${targetData.points.toLocaleString()} xu`, 390, 129);
            
            ctx.fillStyle = '#e67e22'; ctx.font = getFont(14, 'bold'); ctx.fillText('HIỆU ỨNG:', 580, 55);
            ctx.font = getFont(13); ctx.fillStyle = '#a3a6ac';
            let buffYPosition = 80; let activeBuffs = 0;

            if (targetData.buffXTime > now) {
                const remains = Math.ceil((targetData.buffXTime - now) / 1000);
                ctx.fillStyle = '#2ecc71'; ctx.fillText(`> X${targetData.buffX} xu (${Math.floor(remains / 60)}m ${remains % 60}s)`, 580, buffYPosition);
                buffYPosition += 22; activeBuffs++;
            }
            if (targetData.buffFast > now) {
                const remains = Math.ceil((targetData.buffFast - now) / 1000);
                ctx.fillStyle = '#9b59b6'; ctx.fillText(`> Cooldown 1s (${Math.floor(remains / 60)}m ${remains % 60}s)`, 580, buffYPosition);
                buffYPosition += 22; activeBuffs++;
            }
            if (targetData.used_forget_elixir_count > 0) {
                ctx.fillStyle = '#f1c40f'; ctx.fillText(`> Trùng sinh (X${targetData.used_forget_elixir_count * 5} xu)`, 580, buffYPosition);
                buffYPosition += 22; activeBuffs++;
            }
            if (activeBuffs === 0) { ctx.fillStyle = '#72767d'; ctx.fillText(' Không hoạt động', 580, 80); }

            const xpNeeded = targetData.level * 100; const xpPct = Math.min(targetData.xp / xpNeeded, 1);
            ctx.fillStyle = '#a3a6ac'; ctx.font = getFont(13); ctx.fillText(`Kinh nghiệm: ${targetData.xp}/${xpNeeded} XP`, 200, 195);
            ctx.fillStyle = '#2b2d31'; drawRoundRect(ctx, 200, 202, 600, 12, 6); ctx.fill();
            if (xpPct > 0) { ctx.fillStyle = '#00ffaa'; drawRoundRect(ctx, 200, 202, 600 * xpPct, 12, 6); ctx.fill(); }
            
            const energyPct = Math.min(targetData.energy / 100, 1);
            ctx.fillStyle = '#a3a6ac'; ctx.font = getFont(13); ctx.fillText(`Năng lượng: ${targetData.energy}/100 Nl`, 200, 238);
            ctx.fillStyle = '#2b2d31'; drawRoundRect(ctx, 200, 245, 600, 12, 6); ctx.fill();
            if (energyPct > 0) { ctx.fillStyle = '#e67e22'; drawRoundRect(ctx, 200, 245, 600 * energyPct, 12, 6); ctx.fill(); }
            
            return message.reply({ files: [new AttachmentBuilder(canvas.toBuffer('image/png'), { name: 'profile.png' })] });
        } catch (err) { console.error(err); return message.reply('❌ Lỗi dựng hình Canvas!'); }
    }

    if (command === '!shop') {
        if (activeShopMessage && activeShopMessage.message) {
            await activeShopMessage.message.delete().catch(() => {});
        }
        const { embed, totalPages, selectedItems } = createShopEmbed('consumables', 1);
        const shopMsg = await message.channel.send({ 
            embeds: [embed], 
            components: createShopComponents('consumables', 1, totalPages, selectedItems) 
        });
        startShopLiveLoop(shopMsg, 'consumables', 1);
        return;
    }

    if (command === '!bag' || command === '!inventory') {
        if (!userData.inventory || userData.inventory.length === 0) return message.reply('🎒 Kho đồ của bạn hiện đang trống rỗng!');
        const counts = {}; userData.inventory.forEach(id => counts[id] = (counts[id] || 0) + 1);
        
        const embed = new EmbedBuilder()
            .setColor('#3498db').setTitle(`🎒 Túi Đồ Không Gian của ${message.author.username}`)
            .setDescription('Hãy chọn vật phẩm ở bên dưới để sử dụng.');
            
        const menuOptions = [];
        [...new Set(userData.inventory)].forEach(id => {
            const item = findItem(id); if (!item) return;
            menuOptions.push({ label: `${item.name} (x${counts[id]})`, description: item.desc.slice(0, 90), value: id, emoji: item.emoji });
        });
        return message.reply({ embeds: [embed], components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('bag_item_picker').setPlaceholder('🎒 Chọn vật phẩm...').addOptions(menuOptions))] });
    }
});

// ==========================================
// SỰ KIỆN: INTERACTION XỬ LÝ NÚT & MENU
// ==========================================
client.on('interactionCreate', async (interaction) => {
    const userId = interaction.user.id; 
    const userData = await initUser(userId);

    if (interaction.isStringSelectMenu() && interaction.customId === 'shop_change_category') {
        await interaction.deferUpdate(); const category = interaction.values[0];
        if (activeShopMessage) { activeShopMessage.category = category; activeShopMessage.page = 1; }
        await updateLiveShop(interaction);
    }

    if (interaction.isButton() && interaction.customId.startsWith('shop_nav_')) {
        await interaction.deferUpdate(); const parts = interaction.customId.split('_'); const action = parts[2], category = parts[3];
        let currentPage = parseInt(parts[4]); const totalPages = Math.ceil(SHOP_DATA[category].length / 4) || 1;
        
        if (action === 'first') currentPage = 1; 
        else if (action === 'prev') currentPage = Math.max(1, currentPage - 1); 
        else if (action === 'next') currentPage = Math.min(totalPages, currentPage + 1); 
        else if (action === 'last') currentPage = totalPages;
        
        if (activeShopMessage) { activeShopMessage.category = category; activeShopMessage.page = currentPage; }
        await updateLiveShop(interaction);
    }

    if (interaction.isButton() && interaction.customId.startsWith('shop_buy_')) {
        const match = interaction.customId.match(/shop_buy_(.*)_\[(.*)\]_(.*)/);
        if (!match) return interaction.reply({ content: '❌ Thao tác không hợp lệ!', ephemeral: true });
        const category = match[1]; const itemId = match[2]; const currentPage = parseInt(match[3]) || 1;

        const selectedItem = SHOP_DATA[category]?.find(i => i.id === itemId);
        if (!selectedItem) return interaction.reply({ content: '❌ Không tìm thấy vật phẩm này!', ephemeral: true });

        if (category === 'consumables' && shopStock[itemId] === 0) {
            if (activeShopMessage) { activeShopMessage.category = category; activeShopMessage.page = currentPage; }
            await updateLiveShop(interaction.message);
            return interaction.reply({ content: '❌ Mặt hàng này đã hết hàng!', ephemeral: true });
        }

        if (userData.points < selectedItem.price) return interaction.reply({ content: `❌ Số dư xu không đủ! Bạn cần ${selectedItem.price.toLocaleString()} xu.`, ephemeral: true });

        if (category === 'consumables') {
            if (shopStock[itemId] !== Infinity) shopStock[itemId] = shopStock[itemId] - 1;
            userData.inventory.push(itemId);
            userData.points -= selectedItem.price;
            await db.set(`user_${userId}`, userData); 
            if (activeShopMessage) { activeShopMessage.category = category; activeShopMessage.page = currentPage; }
            await updateLiveShop(interaction.message);
            await interaction.reply({ content: `🛍️ Đã mua **${selectedItem.name}** thành công!`, ephemeral: true });
        } 
        else if (category === 'roles' && itemId === 'custom_role_item') {
            const modal = new ModalBuilder().setCustomId(`modal_custom_role_${currentPage}`).setTitle('🎨 Thiết Kế Role Màu Tùy Chỉnh');
            const nameInput = new TextInputBuilder().setCustomId('role_name_input').setLabel('Tên Role Bạn Muốn Đặt là gì?').setPlaceholder('Ví dụ: Thần Đèn...').setStyle(TextInputStyle.Short).setMaxLength(32).setRequired(true);
            const colorInput = new TextInputBuilder().setCustomId('role_color_input').setLabel('Mã màu HEX (Bắt buộc kèm dấu #)').setPlaceholder('Ví dụ: #FF0000...').setStyle(TextInputStyle.Short).setMinLength(7).setMaxLength(7).setRequired(true);
            modal.addComponents(new ActionRowBuilder().addComponents(nameInput), new ActionRowBuilder().addComponents(colorInput));
            await interaction.showModal(modal);
        }
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('modal_custom_role_')) {
        const page = parseInt(interaction.customId.split('_')[3]) || 1;
        const roleName = interaction.fields.getTextInputValue('role_name_input');
        let roleColor = interaction.fields.getTextInputValue('role_color_input').trim();

        const hexRegex = /^#[0-9A-F]{6}$/i;
        if (!hexRegex.test(roleColor)) return interaction.reply({ content: '❌ Mã màu không hợp lệ! Vui lòng nhập đúng dạng #FFFFFF', ephemeral: true });

        const price = 50000;
        if (userData.points < price) return interaction.reply({ content: '❌ Thất bại! Số dư không đủ xu.', ephemeral: true });

        try {
            const guild = interaction.guild;
            const member = await guild.members.fetch(userId);
            if (!guild.members.me.permissions.has('ManageRoles')) return interaction.reply({ content: '❌ Bot đang thiếu quyền `Manage Roles` để tạo và cấp Role!', ephemeral: true });

            const newRole = await guild.roles.create({
                name: roleName,
                color: roleColor,
                reason: `Được mua bởi ${interaction.user.username} qua Shop.`,
                permissions: []
            });

            await member.roles.add(newRole);
            userData.points -= price;
            await db.set(`user_${userId}`, userData); 

            if (activeShopMessage) { activeShopMessage.category = 'roles'; activeShopMessage.page = page; }
            await updateLiveShop(interaction.message).catch(() => {});

            return interaction.reply({ content: `🎉 **Thiết kế thành công!** Đã tạo vai trò **${roleName}** và cấp cho bạn!`, ephemeral: true });
        } catch (error) {
            return interaction.reply({ content: '❌ Thất bại! Vui lòng kiểm tra lại vị trí phân cấp vai trò (Role Hierarchy) của Bot.', ephemeral: true });
        }
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'bag_item_picker') {
        await interaction.deferUpdate();
        const itemId = interaction.values[0]; const item = findItem(itemId); if (!item) return;
        const count = userData.inventory.filter(id => id === itemId).length;

        const detailEmbed = new EmbedBuilder().setColor('#f39c12').setTitle(`${item.emoji} Thông Tin: ${item.name}`).setDescription(`📝 **Mô tả tác dụng:**\n${item.desc}\n\n📦 **Số lượng sở hữu:** \`x${count}\` món.`);
        const actionRow = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`bag_use_${itemId}`).setLabel(`Sử Dụng`).setStyle(ButtonStyle.Primary).setDisabled(count <= 0));
        await interaction.editReply({ embeds: [detailEmbed], components: [interaction.message.components[0], actionRow] });
    }

    // FIX LỖI THAO TÁC THẤT BẠI KHI SỬ DỤNG VẬT PHẨM VÀ UPDATE DROPDOWN
    if (interaction.isButton() && interaction.customId.startsWith('bag_use_')) {
        const itemId = interaction.customId.replace('bag_use_', '');
        const itemIndex = userData.inventory.indexOf(itemId);
        if (itemIndex === -1) return interaction.reply({ content: '❌ Đồ của bạn đã hết!', ephemeral: true });

        userData.inventory.splice(itemIndex, 1);
        const resultEmbed = await executeItemEffects(itemId, userData, userId);
        
        await interaction.reply({ embeds: [resultEmbed] }).catch(console.error);

        if (userData.inventory.length === 0) {
            await interaction.message.edit({ embeds: [new EmbedBuilder().setColor('#c0392b').setTitle(`🎒 Túi Đồ Trống`).setDescription('Đã sử dụng sạch vật phẩm!')], components: [] }).catch(() => {});
        } else {
            const counts = {}; userData.inventory.forEach(id => counts[id] = (counts[id] || 0) + 1);
            const menuOptions = [];
            [...new Set(userData.inventory)].forEach(id => {
                const it = findItem(id); if (!it) return;
                menuOptions.push({ label: `${it.name} (x${counts[id]})`, description: it.desc.slice(0, 90), value: id, emoji: it.emoji });
            });
            
            if (menuOptions.length > 0) {
                await interaction.message.edit({ 
                    embeds: [new EmbedBuilder().setColor('#3498db').setTitle(`🎒 Túi Đồ Không Gian`).setDescription('Hệ thống cập nhật thành công!')], 
                    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('bag_item_picker').setPlaceholder('🎒 Chọn vật phẩm...').addOptions(menuOptions))] 
                }).catch(() => {});
            } else {
                await interaction.message.edit({ embeds: [new EmbedBuilder().setColor('#c0392b').setTitle(`🎒 Túi Đồ Trống`).setDescription('Túi đồ hiện không có vật phẩm hợp lệ!')], components: [] }).catch(() => {});
            }
        }
    }
});

client.login(CONFIG.TOKEN);