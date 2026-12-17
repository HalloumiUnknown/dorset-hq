// Common shopping items: plain data, so items can be added or changed here without touching the UI.
// unit: what the options measure (volume, weight, count, pack, size); options: amounts to pick from.
// Anyone can still type any item and any amount.
const row = (category) => (name, unit, ...options) => ({ name, category, unit, options });

const dairy = row("Dairy and eggs");
const bakery = row("Bread and bakery");
const meat = row("Meat and fish");
const veg = row("Fruit and veg");
const pantry = row("Pantry");
const sauces = row("Oils, sauces and spices");
const drinks = row("Drinks");
const frozen = row("Frozen");
const cleaning = row("Cleaning");
const home = row("Bathroom and household");

export const COMMON_ITEMS = [
  dairy("Milk", "volume", "1 L", "2 L", "3 L"),
  dairy("Butter", "weight", "250 g", "500 g"),
  dairy("Eggs", "count", "6", "12", "18"),
  dairy("Cheese (block)", "weight", "250 g", "500 g", "1 kg"),
  dairy("Shredded cheese", "weight", "250 g", "500 g"),
  dairy("Yoghurt", "weight", "500 g", "1 kg"),
  dairy("Cream", "volume", "300 mL", "600 mL"),

  bakery("Bread", "count", "1 loaf", "2 loaves"),
  bakery("Wraps", "pack", "1 pack", "2 packs"),
  bakery("English muffins", "pack", "1 pack", "2 packs"),

  meat("Chicken breast", "weight", "500 g", "1 kg"),
  meat("Beef mince", "weight", "500 g", "1 kg"),
  meat("Sausages", "pack", "1 pack", "2 packs"),
  meat("Bacon", "pack", "1 pack", "2 packs"),
  meat("Tuna (tin)", "count", "1", "2", "4"),

  veg("Bananas", "count", "1 bunch", "2 bunches"),
  veg("Apples", "weight", "1 kg", "2 kg"),
  veg("Onions", "weight", "1 kg", "2 kg"),
  veg("Potatoes", "weight", "1 kg", "2 kg"),
  veg("Carrots", "weight", "1 kg"),
  veg("Tomatoes", "weight", "500 g", "1 kg"),
  veg("Lettuce", "count", "1", "2"),
  veg("Garlic", "count", "1 bulb", "2 bulbs"),
  veg("Frozen veg", "weight", "500 g", "1 kg"),

  pantry("Rice", "weight", "1 kg", "2 kg"),
  pantry("Pasta", "weight", "500 g", "1 kg"),
  pantry("Cereal", "pack", "1 box", "2 boxes"),
  pantry("Oats", "weight", "1 kg"),
  pantry("Flour", "weight", "1 kg", "2 kg"),
  pantry("Sugar", "weight", "1 kg", "2 kg"),
  pantry("Canned tomatoes", "count", "1", "2", "4"),
  pantry("Baked beans", "count", "1", "2", "4"),
  pantry("Pasta sauce", "count", "1", "2"),
  pantry("Peanut butter", "pack", "1 jar"),
  pantry("Vegemite", "pack", "1 jar"),
  pantry("Noodles (instant)", "pack", "1 pack", "5 pack"),
  pantry("Stock cubes", "pack", "1 box"),

  sauces("Olive oil", "volume", "500 mL", "1 L"),
  sauces("Cooking oil", "volume", "1 L", "2 L"),
  sauces("Tomato sauce", "pack", "1 bottle"),
  sauces("Soy sauce", "pack", "1 bottle"),
  sauces("Mayonnaise", "pack", "1 jar"),
  sauces("Salt", "pack", "1 pack"),
  sauces("Pepper", "pack", "1 pack"),

  drinks("Coffee", "weight", "200 g", "500 g"),
  drinks("Tea bags", "pack", "1 box"),
  drinks("Juice", "volume", "1 L", "2 L"),
  drinks("Water (bottles)", "pack", "1 pack"),

  frozen("Frozen pizza", "count", "1", "2"),
  frozen("Ice cream", "pack", "1 tub", "2 tubs"),
  frozen("Frozen chips", "weight", "1 kg", "2 kg"),

  cleaning("Dishwashing liquid", "pack", "1 bottle"),
  cleaning("Dishwasher tablets", "pack", "1 box"),
  cleaning("Sponges", "pack", "1 pack"),
  cleaning("Bin bags", "size", "Small, 1 roll", "Large, 1 roll", "Extra large, 1 roll"),
  cleaning("Paper towel", "pack", "1 pack", "2 packs"),
  cleaning("Surface spray", "pack", "1 bottle"),
  cleaning("Laundry liquid", "pack", "1 bottle"),
  cleaning("Hand soap", "pack", "1 bottle", "Refill"),

  home("Toilet paper", "pack", "1 pack (12)", "1 pack (24)"),
  home("Tissues", "pack", "1 box"),
  home("Toothpaste", "pack", "1 tube"),
  home("Shampoo", "pack", "1 bottle"),
  home("Deodorant", "count", "1"),
  home("Light bulbs", "size", "Bayonet (B22)", "Screw (E27)", "Small screw (E14)"),
  home("Batteries", "size", "AA pack", "AAA pack", "9V"),
  home("Cling wrap", "pack", "1 roll"),
  home("Aluminium foil", "pack", "1 roll"),
  home("Baking paper", "pack", "1 roll"),
  home("Zip lock bags", "size", "Small", "Medium", "Large", "Extra large"),
];
