import { hexToBytes, type Hex } from 'viem'

// A readable name for a package: two words and a number from the first bytes of its id, for example
// "Amber Falcon 42". The same id always gives the same name, in the app and in the dashboard. People say
// it at a handover; the id stays for technical checks. About 370 000 names: two packages can share one,
// so every screen keeps the id at hand.

export const ADJECTIVES = [
  'Amber', 'Azure', 'Bold', 'Brave', 'Bright', 'Calm', 'Cobalt', 'Clear',
  'Coral', 'Crisp', 'Dawn', 'Deep', 'Dusty', 'Early', 'Fair', 'Fern',
  'Firm', 'Frost', 'Gentle', 'Golden', 'Grand', 'Green', 'Happy', 'Hazel',
  'Honey', 'Ivory', 'Jade', 'Kind', 'Late', 'Lemon', 'Light', 'Lucky',
  'Mellow', 'Mild', 'Misty', 'Noble', 'North', 'Olive', 'Pale', 'Pearl',
  'Plain', 'Proud', 'Quick', 'Quiet', 'Rapid', 'Ruby', 'Rustic', 'Sandy',
  'Silver', 'Simple', 'Slate', 'Snowy', 'Solid', 'South', 'Steady', 'Stone',
  'Sunny', 'Swift', 'Tidy', 'True', 'Velvet', 'Warm', 'Wild', 'Young',
] as const

export const NOUNS = [
  'Badger', 'Beacon', 'Birch', 'Bison', 'Brook', 'Canyon', 'Cedar', 'Comet',
  'Crane', 'Delta', 'Dolphin', 'Eagle', 'Falcon', 'Fjord', 'Forest', 'Fox',
  'Garden', 'Glacier', 'Harbor', 'Hawk', 'Heron', 'Hill', 'Island', 'Lagoon',
  'Lantern', 'Lark', 'Linden', 'Lynx', 'Maple', 'Meadow', 'Mesa', 'Moose',
  'Oak', 'Orchard', 'Osprey', 'Otter', 'Owl', 'Panda', 'Pine', 'Pioneer',
  'Plover', 'Prairie', 'Quail', 'Raven', 'Reef', 'Ridge', 'River', 'Robin',
  'Sparrow', 'Spruce', 'Summit', 'Swan', 'Thistle', 'Tiger', 'Valley', 'Violet',
  'Walrus', 'Willow', 'Wolf', 'Wren', 'Yak', 'Yarrow', 'Zebra', 'Zephyr',
] as const

/** "Amber Falcon 42" for a bytes32 package id. */
export function packageName(packageId: Hex): string {
  const bytes = hexToBytes(packageId)
  const adjective = ADJECTIVES[bytes[0]! % ADJECTIVES.length]!
  const noun = NOUNS[bytes[1]! % NOUNS.length]!
  const number = 10 + ((bytes[2]! * 256 + bytes[3]!) % 90)
  return `${adjective} ${noun} ${number}`
}
