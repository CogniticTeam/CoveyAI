// What "Discover" shows on Desktop: the templates of the service, and more ideas of our own. Every picture was made by
// Seedream 5.0 Flash from the text below it and comes with the app, so the page is there at once, also offline. The
// files carry the hidden AI label; the page says in words that AI made them.
import type { ImageTemplate, ImageTemplateCatalog } from '@/api/images';

type Texts = [simplified: string, traditional: string, english: string];
type Idea = { id: string; category: string; aspectRatio: string; title: Texts; prompt: Texts };

export const IDEAS: readonly Idea[] = [
	{ id: "neon-alley", category: "photo", aspectRatio: "9:16", title: ["霓虹雨巷", "霓虹雨巷", "Neon alley"], prompt: ["夜里下过雨的窄巷，霓虹灯在湿地面上映出彩色倒影，一把红伞靠在门边，没有人，没有文字。", "夜裡下過雨的窄巷，霓虹燈在濕地面上映出彩色倒影，一把紅傘靠在門邊，沒有人，沒有文字。", "A narrow alley at night after rain, neon light reflected in color on the wet ground, a red umbrella leaning by a door, no people, no text."] },
	{ id: "desert-road", category: "photo", aspectRatio: "16:9", title: ["沙漠公路", "沙漠公路", "Desert road"], prompt: ["笔直的公路穿过沙漠伸向远山，黄昏，低角度，宽阔的天空。", "筆直的公路穿過沙漠伸向遠山，黃昏，低角度，寬闊的天空。", "A straight road through the desert toward distant mountains, dusk, low angle, a wide sky."] },
	{ id: "ramen-steam", category: "photo", aspectRatio: "1:1", title: ["热汤面", "熱湯麵", "Hot ramen"], prompt: ["一碗热气腾腾的拉面，溏心蛋和葱花，深色木桌，侧逆光，俯拍四十五度。", "一碗熱騰騰的拉麵，溏心蛋和蔥花，深色木桌，側逆光，四十五度俯拍。", "A steaming bowl of ramen with a soft-boiled egg and scallions, dark wooden table, light from behind and to the side, shot from 45 degrees above."] },
	{ id: "dew-macro", category: "photo", aspectRatio: "3:2", title: ["晨露微距", "晨露微距", "Morning dew"], prompt: ["草叶上的一排露珠，微距，背景虚化成柔和的绿色光斑。", "草葉上的一排露珠，微距，背景虛化成柔和的綠色光斑。", "A row of dewdrops on a blade of grass, macro, the background blurred into soft green spots of light."] },
	{ id: "tide-aerial", category: "photo", aspectRatio: "4:3", title: ["俯瞰潮汐", "俯瞰潮汐", "Tide from above"], prompt: ["正上方俯瞰的海岸线，白浪在深色沙滩上画出弧线，极简构图。", "正上方俯瞰的海岸線，白浪在深色沙灘上畫出弧線，極簡構圖。", "A coastline seen from straight above, white surf drawing curves on dark sand, minimal composition."] },
	{ id: "greenhouse", category: "photo", aspectRatio: "3:4", title: ["玻璃温室", "玻璃溫室", "Glasshouse"], prompt: ["老式玻璃温室内部，高大的蕨类和棕榈，阳光透过玻璃洒下来，没有人。", "老式玻璃溫室內部，高大的蕨類和棕櫚，陽光透過玻璃灑下來，沒有人。", "Inside an old glasshouse, tall ferns and palms, sunlight falling through the panes, no people."] },
	{ id: "owl-dusk", category: "photo", aspectRatio: "2:3", title: ["黄昏的猫头鹰", "黃昏的貓頭鷹", "Owl at dusk"], prompt: ["一只仓鸮停在木桩上看向镜头，黄昏暖光，背景虚化的麦田。", "一隻倉鴞停在木樁上看向鏡頭，黃昏暖光，背景虛化的麥田。", "A barn owl on a wooden post looking into the camera, warm light at dusk, a blurred wheat field behind."] },
	{ id: "still-citrus", category: "photo", aspectRatio: "4:3", title: ["柑橘静物", "柑橘靜物", "Citrus still life"], prompt: ["切开的橙子和柚子放在亚麻布上，硬朗的阳光和清晰的影子，古典静物风格。", "切開的柳橙和葡萄柚放在亞麻布上，強烈的陽光和清晰的影子，古典靜物風格。", "Cut oranges and grapefruit on linen, hard sunlight and crisp shadows, in the style of a classic still life."] },
	{ id: "cloud-library", category: "illustration", aspectRatio: "16:9", title: ["云上图书馆", "雲上圖書館", "Library in the clouds"], prompt: ["漂在云海上的圆形图书馆，书架环绕着中央的大树，晨光，细腻的幻想插画。", "飄在雲海上的圓形圖書館，書架環繞著中央的大樹，晨光，細膩的幻想插畫。", "A round library floating above a sea of clouds, shelves circling a great tree in the middle, morning light, detailed fantasy illustration."] },
	{ id: "whale-city", category: "illustration", aspectRatio: "21:9", title: ["城市上空的鲸", "城市上空的鯨", "Whale over the city"], prompt: ["巨大的鲸鱼缓缓游过夜晚的城市上空，窗户亮着灯，深蓝色调，绘本质感。", "巨大的鯨魚緩緩游過夜晚的城市上空，窗戶亮著燈，深藍色調，繪本質感。", "A huge whale swimming slowly over a city at night, lit windows, deep blue tones, picture-book texture."] },
	{ id: "origami-forest", category: "illustration", aspectRatio: "3:4", title: ["折纸森林", "摺紙森林", "Origami forest"], prompt: ["完全由折纸构成的森林，一只折纸鹿站在中间，纸张折痕清晰，柔和的顶光。", "完全由摺紙構成的森林，一隻摺紙鹿站在中間，紙張摺痕清晰，柔和的頂光。", "A forest made entirely of folded paper with an origami deer in the middle, clear creases, soft light from above."] },
	{ id: "pixel-castle", category: "illustration", aspectRatio: "1:1", title: ["像素城堡", "像素城堡", "Pixel castle"], prompt: ["像素风格的海底城堡，珊瑚和气泡，有限的色板，边缘锐利。", "像素風格的海底城堡，珊瑚和氣泡，有限的色板，邊緣銳利。", "A pixel-art castle under the sea, coral and bubbles, a limited palette, sharp edges."] },
	{ id: "ink-mountain", category: "illustration", aspectRatio: "9:16", title: ["水墨远山", "水墨遠山", "Ink mountains"], prompt: ["竖幅水墨山水，层层远山隐在雾里，一叶小舟，大面积留白，没有题字和印章。", "直幅水墨山水，層層遠山隱在霧裡，一葉小舟，大面積留白，沒有題字和印章。", "A tall ink-wash landscape, layers of distant mountains in mist, one small boat, plenty of empty space, no inscription or seal."] },
	{ id: "robot-school", category: "illustration", aspectRatio: "4:3", title: ["机器人上学", "機器人上學", "Robot’s first day"], prompt: ["圆头圆脑的小机器人背着书包站在公交站，清晨，温暖的绘本风格。", "圓頭圓腦的小機器人背著書包站在公車站，清晨，溫暖的繪本風格。", "A small round-headed robot with a school bag at a bus stop, early morning, warm picture-book style."] },
	{ id: "koi-pattern", category: "illustration", aspectRatio: "1:1", title: ["锦鲤花纹", "錦鯉花紋", "Koi pattern"], prompt: ["红白锦鲤和水波组成的对称图案，扁平配色，像一块织物印花。", "紅白錦鯉和水波組成的對稱圖案，扁平配色，像一塊織物印花。", "A symmetrical pattern of red and white koi and ripples, flat colors, like a printed fabric."] },
	{ id: "jellyfish-lamp", category: "illustration", aspectRatio: "2:3", title: ["水母吊灯", "水母吊燈", "Jellyfish lamp"], prompt: ["水母形状的吊灯悬在暗色房间里，触须是发光的细线，梦幻而安静。", "水母形狀的吊燈懸在暗色房間裡，觸鬚是發光的細線，夢幻而安靜。", "A pendant lamp shaped like a jellyfish in a dark room, its tentacles thin glowing threads, dreamy and quiet."] },
	{ id: "paper-city", category: "illustration", aspectRatio: "3:2", title: ["剪纸城市", "剪紙城市", "Paper city"], prompt: ["多层剪纸做成的城市天际线，每层颜色由浅到深，阴影让层次分明。", "多層剪紙做成的城市天際線，每層顏色由淺到深，陰影讓層次分明。", "A city skyline of layered cut paper, each layer from light to dark, shadows setting the layers apart."] },
	{ id: "knit-breakfast", category: "design", aspectRatio: "1:1", title: ["毛线早餐", "毛線早餐", "Knitted breakfast"], prompt: ["煎蛋、吐司和咖啡都由毛线钩织而成，浅黄背景，正上方俯拍，商业摄影。", "煎蛋、吐司和咖啡都由毛線鉤織而成，淺黃背景，正上方俯拍，商業攝影。", "A fried egg, toast and coffee, all crocheted from yarn, pale yellow background, shot from straight above, commercial photography."] },
	{ id: "perfume", category: "design", aspectRatio: "3:4", title: ["香水瓶", "香水瓶", "Perfume bottle"], prompt: ["方形玻璃香水瓶立在石块上，瓶身没有标签，暖色背景，水面倒影。", "方形玻璃香水瓶立在石塊上，瓶身沒有標籤，暖色背景，水面倒影。", "A square glass perfume bottle on a stone, no label, warm background, reflected in water."] },
	{ id: "sneaker", category: "design", aspectRatio: "4:3", title: ["悬浮跑鞋", "懸浮跑鞋", "Floating sneaker"], prompt: ["一只白色跑鞋悬浮在空中，周围是飞散的彩色粉末，灰色背景，没有商标。", "一隻白色跑鞋懸浮在空中，周圍是飛散的彩色粉末，灰色背景，沒有商標。", "A white running shoe floating in the air with colored powder bursting around it, gray background, no logo."] },
	{ id: "reading-nook", category: "design", aspectRatio: "3:2", title: ["窗边书房", "窗邊書房", "Reading nook"], prompt: ["北欧风格的窗边阅读角，单人椅、落地灯和书架，下午的光。", "北歐風格的窗邊閱讀角，單人椅、落地燈和書架，下午的光。", "A Scandinavian reading corner by the window: an armchair, a floor lamp and a bookcase, afternoon light."] },
	{ id: "crest", category: "design", aspectRatio: "1:1", title: ["狐狸队徽", "狐狸隊徽", "Fox crest"], prompt: ["盾形队徽，一只简化的狐狸头，两种颜色，线条干净，没有文字，白色背景。", "盾形隊徽，一隻簡化的狐狸頭，兩種顏色，線條乾淨，沒有文字，白色背景。", "A shield-shaped team crest with a simplified fox head, two colors, clean lines, no text, white background."] },
	{ id: "app-icon-set", category: "design", aspectRatio: "16:9", title: ["玻璃图标", "玻璃圖示", "Glass icons"], prompt: ["六个半透明玻璃质感的立体图标排成一行：云、叶子、钟、锁、信封、星，浅色背景，没有文字。", "六個半透明玻璃質感的立體圖示排成一行：雲、葉子、鐘、鎖、信封、星，淺色背景，沒有文字。", "Six translucent glass 3D icons in a row: cloud, leaf, clock, lock, envelope, star, pale background, no text."] },
	{ id: "plate-pattern", category: "design", aspectRatio: "1:1", title: ["手绘餐盘", "手繪餐盤", "Hand-painted plate"], prompt: ["一只手绘蓝色植物花纹的瓷盘，正上方俯拍，白色桌布，柔和的影子。", "一隻手繪藍色植物花紋的瓷盤，正上方俯拍，白色桌布，柔和的影子。", "A porcelain plate with hand-painted blue plants, shot from straight above, white tablecloth, soft shadows."] },
];

/**
 * The templates of the service in the words it sends for English. It has no texts in other languages, so the app
 * brings its own (`images.ideas.<id>`), but only while the service still sends exactly these words.
 */
export const SERVICE_IDEAS: Readonly<Record<string, readonly [title: string, prompt: string]>> = {
	"film-look": ["Film look", "Give this photo a film look: soft natural light, fine grain, slightly warm tones, gentle highlights. Keep the subject, framing and details as they are."],
	"clean-background": ["Clear background", "Remove passers-by and clutter from the background and fill in what they covered. Keep the subject, framing, light and color as they are."],
	"pet-storybook": ["Storybook pet", "Draw the pet in this photo as a storybook illustration: colored pencil lines, soft watercolor washes, a simple background. Keep its coat, markings and expression."],
	"first-snow": ["Make it snow", "Turn this photo into a morning after snow: fresh snow on roofs, ground and branches, pale blue sky, soft light. Keep the buildings, road and camera angle as they are."],
	"watercolor-town": ["Watercolor town", "A watercolor of a seaside town at dawn: a cobbled lane down to the harbor, a few small boats at the quay, light mist, plenty of white space, visible paper grain."],
	"tiny-room": ["Tiny room", "An isometric miniature study: wooden desk, lamp, plants and a wall of books, modeled in clay, soft light from the side, plain background."],
	"picture-book": ["Storybook page", "A page from a children’s book: a fox carrying a lantern through a snowy forest, warm light on the snow, colored pencil texture, room for text at the top."],
	"night-train": ["Night train", "A vintage travel poster: a train crossing a valley at night, warm light in the windows, deep blue sky, simple blocks of color, no text."],
	"logo-draft": ["Logo draft", "A logo for a neighborhood café: a simple shape combining a cup and a street corner, one color on white, crisp edges, no text."],
	"product-shot": ["Product shot", "A product shot of a ceramic mug: light gray background, soft light from the left, natural shadow, matte finish, clean frame, no text or props."],
	"event-poster": ["Event poster", "A poster for a spring plant market: lots of white space, one hand-drawn flower lying across the center, room for a title at the top, three colors at most, no text."],
	"sticker-set": ["Sticker set", "Six stickers in two rows: one ginger cat with six expressions, bold outlines, white borders, one consistent style, pale background."],
};

/** The order of the page: subjects, colors and shapes take turns. Anything unknown follows at the end. */
export const ORDER: readonly string[] = [
	'cloud-library', 'film-look', 'owl-dusk', 'sneaker', 'origami-forest', 'desert-road',
	'pet-storybook', 'neon-alley', 'koi-pattern', 'reading-nook', 'night-train', 'still-citrus',
	'clean-background', 'jellyfish-lamp', 'knit-breakfast', 'picture-book', 'greenhouse', 'crest',
	'whale-city', 'product-shot', 'ink-mountain', 'first-snow', 'tiny-room', 'perfume',
	'tide-aerial', 'watercolor-town', 'sticker-set', 'robot-school', 'ramen-steam', 'event-poster',
	'paper-city', 'plate-pattern', 'app-icon-set', 'pixel-castle', 'dew-macro', 'logo-draft',
];
/** Good enough to be looked at closely. */
const LARGE = new Set(['film-look', 'origami-forest', 'reading-nook', 'clean-background', 'greenhouse', 'tiny-room', 'robot-school', 'pet-storybook']);

export type DiscoverIdea = ImageTemplate & { /** Height ÷ width of its picture, when the picture comes with the app. */ ratio?: number; large?: boolean };

/** `pictures`: file and shape of the pictures in the app, by id. An idea of ours without one is not shown. */
export function discoverIdeas(catalog: ImageTemplateCatalog, language: string, pictures: Readonly<Record<string, { src: string; ratio: number }>>,
	/** The app's own words for `<id>.title` and `<id>.prompt` in languages other than Chinese and English; `fallback` when it has none. */
	words: (key: string, fallback: string) => string = (_key, fallback) => fallback): DiscoverIdea[] {
	const text = /^zh-(?:tw|hk|hant|mo)/i.test(language) ? 1 : /^zh/i.test(language) ? 0 : 2;
	const own = !/^(?:en|zh)/i.test(language);
	const speak = (template: ImageTemplate): ImageTemplate => {
		const sent = SERVICE_IDEAS[template.id];
		if (!own || (sent && (sent[0] !== template.title || sent[1] !== template.prompt)) || (!sent && known.has(template.id))) return template;
		return { ...template, title: words(`${template.id}.title`, template.title), prompt: words(`${template.id}.prompt`, template.prompt) };
	};
	const dress = (template: ImageTemplate): DiscoverIdea => {
		const picture = pictures[template.id];
		return picture ? { ...template, thumb: picture.src, image: picture.src, ratio: picture.ratio, large: LARGE.has(template.id) } : template;
	};
	const known = new Set(catalog.templates.map(template => template.id)), categories = new Set(catalog.categories.map(category => category.id));
	const place = (id: string) => { const at = ORDER.indexOf(id); return at < 0 ? ORDER.length : at; };
	return [
		...catalog.templates,
		...IDEAS.filter(idea => pictures[idea.id] && !known.has(idea.id) && categories.has(idea.category))
			.map(({ id, category, aspectRatio, title, prompt }): ImageTemplate => ({ id, category, aspectRatio, title: title[text], prompt: prompt[text], needsPhoto: false, thumb: null, image: null })),
	].map(speak).map(dress).sort((a, b) => place(a.id) - place(b.id));
}
