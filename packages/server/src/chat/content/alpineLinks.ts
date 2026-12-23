/**
 * Where the bot's links go on the Alpine Dryers site. The bot writes links the way the old React prototype did
 * (/product/<code>, /products#<series>); the widget turns each into the real Miva page using this map. A link with
 * no entry here is shown as plain text, never as a broken link.
 *
 * Product map generated from the site-redesign crosswalk (preview slug to the one canonical page). Series and
 * contact pages come from the draft widget config. NOT YET CHECKED against the live store: run the link check
 * before turning the bot on.
 */
export interface ChatLinks {
  contactUrl: string | null;
  /** Where a shopper checks an order themselves (signs in to see it). Used until the bot can look orders up. */
  orderStatusUrl?: string | null;
  phone: string;
  series: Record<string, string>;
  products: Record<string, string>;
}

export const ALPINE_LINKS: ChatLinks = {
  contactUrl: "/contact-us.html",
  orderStatusUrl: "/order-history-list.html",
  phone: "800-964-3095",
  series: {
    "": "/alpine-dryers.html",
    "pro-series": "/alpine-dryers-110v.html",
    "pro-series-230v": "/alpine-dryers-230v.html",
    "black-diamond-series": "/alpine-dryers-black-diamond-series.html",
    "zephyr-series": "/zephyr-dryers.html",
    "locker-dryers": "/locker-dryers.html",
    "fire-rescue-series": "/fire-and-rescue-turnout-gear-dryers.html"
  },
  products: {
    "2-way-attachment": "/alpine-dryers-2-way-attachment.html",
    "230v-horizontal-wall-mounted-6-pair-boot-and-glove-dryer": "/alpine-dryers-230v-horizontal-wall-mounted-6-pair-boot-and-glove-dryer.html",
    "230v-wall-mounted-12-pair-boot-and-glove-dryer": "/alpine-dryers-230v-wall-mounted-12-pair-boot-and-glove-dryer.html",
    "230v-wall-mounted-18-pair-boot-and-glove-dryer": "/alpine-dryers-230v-wall-mounted-18-pair-boot-and-glove-dryer.html",
    "230v-wall-mounted-24-pair-boot-and-glove-dryer": "/alpine-dryers-230v-wall-mounted-24-pair-boot-and-glove-dryer.html",
    "230v-wall-mounted-6-pair-boot-and-glove-dryer-base-unit": "/alpine-dryers-230v-wall-mounted-6-pair-boot-and-glove-dryer-base-unit.html",
    "230v-wall-mounted-6-pair-boot-and-glove-dryer-expansion-unit": "/alpine-dryers-230v-wall-mounted-6-pair-boot-and-glove-dryer-expansion-unit.html",
    "alpine-dryers-black-diamond-wall-mounted-4-pair-locker-boot-and-glove-dryer": "/alpine-dryers-black-diamond-wall-mounted-4-pair-locker-boot-and-glove-dryer.html",
    "alpine-dryers-black-diamond-wall-mounted-8-pair-locker-boot-and-glove-dryer": "/alpine-dryers-black-diamond-wall-mounted-8-pair-locker-boot-and-glove-dryer.html",
    "apparel-extension-arm-attachment": "/alpine-dryers-apparel-extension-arm-attachment.html",
    "black-diamond-series-freestanding-base-rolling-caster-accessory-kit": "/alpine-dryers-black-diamond-series-freestanding-base-rolling-caster-accessory-kit.html",
    "black-diamond-wall-mounted-16-pair-boot-and-glove-dryer": "/alpine-dryers-black-diamond-wall-mounted-16-pair-boot-and-glove-dryer.html",
    "black-diamond-wall-mounted-2-pair-locker-boot-and-glove-dryer": "/alpine-dryers-black-diamond-wall-mounted-2-pair-locker-boot-and-glove-dryer.html",
    "black-diamond-wall-mounted-4-pair-boot-and-glove-dryer": "/alpine-dryers-black-diamond-wall-mounted-4-pair-boot-and-glove-dryer.html",
    "black-diamond-wall-mounted-8-pair-boot-and-glove-dryer": "/alpine-dryers-black-diamond-wall-mounted-8-pair-boot-and-glove-dryer.html",
    "expander-loop-attachment-2-pack": "/alpine-dryers-expander-loop-attachment-2-pack.html",
    "freestanding-base-attachment": "/alpine-dryers-freestanding-base-attachment.html",
    "helmet-drying-attachment": "/alpine-dryers-helmet-drying-attachment.html",
    "horizontal-wall-mounted-6-pair-boot-and-glove-dryer": "/alpine-dryers-horizontal-wall-mounted-6-pair-boot-and-glove-dryer.html",
    "rolling-stand-attachment": "/alpine-dryers-rolling-stand-attachment.html",
    "straight-extension-arm-attachment": "/alpine-dryers-straight-extension-arm-attachment.html",
    "turnout-gear-dryer-5-set-mobile-drying-unit-fire-rescue-series-by-alpine-dryers": "/turnout-gear-dryer-5-set-mobile-drying-unit-fire-rescue-series-by-alpine-dryers.html",
    "turnout-gear-ppe-drying-cabinet-holds-6-sets-of-gear-fire-rescue-series-by-alpine-dryers": "/turnout-gear-ppe-drying-cabinet-holds-6-sets-of-gear-fire-rescue-series-by-alpine-dryers.html",
    "wall-mounted-12-pair-boot-and-glove-dryer": "/alpine-dryers-wall-mounted-12-pair-boot-and-glove-dryer.html",
    "wall-mounted-18-pair-boot-and-glove-dryer": "/alpine-dryers-wall-mounted-18-pair-boot-and-glove-dryer.html",
    "wall-mounted-24-pair-boot-and-glove-dryer": "/alpine-dryers-wall-mounted-24-pair-boot-and-glove-dryer.html",
    "wall-mounted-6-pair-boot-and-glove-dryer-and-base-unit": "/alpine-dryers-wall-mounted-6-pair-boot-and-glove-dryer-and-base-unit.html",
    "wall-mounted-6-pair-boot-and-glove-dryer-expansion-unit": "/alpine-dryers-wall-mounted-6-pair-boot-and-glove-dryer-expansion-unit.html",
    "zephyr-12-pair-gear-dryer-for-boots-shoes-gloves-and-6-helmets-by-alpine-dryers": "/zephyr-12-pair-gear-dryer-for-boots-shoes-gloves-and-6-helmets-by-alpine-dryers.html",
    "zephyr-2-pair-gear-dryer-for-boots-shoes-gloves-and-1-helmet-by-alpine-dryers": "/zephyr-2-pair-gear-dryer-for-boots-shoes-gloves-and-1-helmet-by-alpine-dryers.html",
    "zephyr-4-pair-gear-dryer-for-boots-shoes-gloves-and-2-helmets-by-alpine-dryers": "/zephyr-4-pair-gear-dryer-for-boots-shoes-gloves-and-2-helmets-by-alpine-dryers.html",
    "zephyr-8-pair-gear-dryer-for-boots-shoes-gloves-and-4-helmets-by-alpine-dryers": "/zephyr-8-pair-gear-dryer-for-boots-shoes-gloves-and-4-helmets-by-alpine-dryers.html",
    "zephyr-locker-dryer-for-1-pair-boots-1-pair-gloves-and-1-helmet-by-alpine-dryers": "/zephyr-locker-dryer-for-1-pair-boots-1-pair-gloves-and-1-helmet-by-alpine-dryers.html",
    "zephyr-locker-dryer-for-2-pair-boots-2-pair-gloves-and-2-helmets-by-alpine-dryers": "/zephyr-locker-dryer-for-2-pair-boots-2-pair-gloves-and-2-helmets-by-alpine-dryers.html",
    "zephyr-replacement-leg-assembly-pair": "/zephyr-replacement-leg-assembly-pair.html",
    "zephyr-replacement-locker-mounting-brackets-set": "/zephyr-replacement-locker-mounting-brackets-set.html",
    "zephyr-spare-drying-arms-with-loop-assembly-pair": "/zephyr-spare-drying-arms-with-loop-assembly-pair.html",
    "zephyr-spare-port-cover-each": "/zephyr-spare-port-cover-each.html",
    "zephyr-spare-ski-boot-drying-hoses-pair": "/zephyr-spare-ski-boot-drying-hoses-pair.html",
    "zephyr-spare-tall-arm-with-helmet-assembly-each": "/zephyr-spare-tall-arm-with-helmet-assembly-each.html",
    "zephyr-wall-mounted-12-pair-gear-dryer-for-boots-shoes-gloves-and-6-helmets-by-alpine-dryers": "/zephyr-wall-mounted-12-pair-gear-dryer-for-boots-shoes-gloves-and-6-helmets-by-alpine-dryers.html",
    "zephyr-wall-mounted-2-pair-gear-dryer-for-boots-shoes-gloves-and-1-helmet-by-alpine-dryers": "/zephyr-wall-mounted-2-pair-gear-dryer-for-boots-shoes-gloves-and-1-helmet-by-alpine-dryers.html",
    "zephyr-wall-mounted-4-pair-gear-dryer-for-boots-shoes-gloves-and-2-helmets-by-alpine-dryers": "/zephyr-wall-mounted-4-pair-gear-dryer-for-boots-shoes-gloves-and-2-helmets-by-alpine-dryers.html",
    "zephyr-wall-mounted-8-pair-gear-dryer-for-boots-shoes-gloves-and-4-helmets-by-alpine-dryers": "/zephyr-wall-mounted-8-pair-gear-dryer-for-boots-shoes-gloves-and-4-helmets-by-alpine-dryers.html"
  },
};
