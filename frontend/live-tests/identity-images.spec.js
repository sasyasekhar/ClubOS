import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const green = "iVBORw0KGgoAAAANSUhEUgAAAHgAAABaCAIAAAD8YgW4AAAB00lEQVR42u2d220CQRAEoeUUnYRFOJaTcEz+8LeTIAAkI3Q3Oz3bNd9I11sUc7s8huvv38+Fqi+BANCApgANaEBTgAY0BWjXehuR8v328f8Dvj+/zJdw9TyCPyU7jrsd6IOIbXG7gD6RryfxftCliH1wK4Ty4msZGd247Ba1lUa56+pKo9yVQYGUW5Iok/L6PIqlvDiVkimvzKZwyssSauIaKjbC1aw1lPI41rzxP3/XUd00Zkmt2Bvg4uSTWsejwv6fYNWCnqtzXX7N1XmW1Ow6xoJef0IZsf3A6JlGdx24/aXGaG6GL6pqvv3AaEC/Lqmz1OJAuGZF2kZnc6np0dmgj4jpKTVGB4M+rqSh1BidCvosGd2kxuhI0OdqaCU1Rg8EfdCgCgF9ImF0WOuo66cmnRqjk0BXS+cgtbZ8nRquRdvrbGKAdr35uK1CCTrzo3t2HUvcWa9YYzCMHt46nkrR1TG7gtXO6xj3TY+6p5/WscWuY9aeujSttj+SmeRUwvHXIaESTmUO2RRyAm5Ppe3noJnkUcLMOYckCpnv155BObMUe6/ePAR28Rm98QnmjX/mRzM/monozPhnxj//WsEfR/IpOKApQAMa0BSgAU0B2rXuZvbusjVXIKkAAAAASUVORK5CYII=";
const gold = "iVBORw0KGgoAAAANSUhEUgAAAHgAAABaCAIAAAD8YgW4AAAB1UlEQVR42u2d220CQRAEoeUQHYSD4NNBOAjH4WCcgH8JAMkI3c1Oz3bNN9L1FsXcLo/h+vf7c6HqSyAANKApQAMa0BSgAU0B2rXeRqS8fbz//4DPr2/zJVw9j+BPyY7jbgf6IGJb3C6gT+TrSbwfdCliH9wKobz4WkZGNy67RW2lUe66utIod2VQIOWWJMqkvD6PYikvTqVkyiuzKZzysoSauIaKjXA1aw2lPI41b/zP33VUN41ZUiv2Brg4+aTW8aiw/ydYtaDn6lyXX3N1niU1u46xoNefUEZsPzB6ptFdB25/qTGam+GLqppvPzAa0K9L6iy1OBCuWZG20dlcanp0NugjYnpKjdHBoI8raSg1RqeCPktGN6kxOhL0uRpaSY3RA0EfNKhCQJ9IGB3WOur6qUmnxugk0NXSOUitLV+nhmvR9jqbGKBdbz5uq1CCzvzonl3HEnfWK9YYDKOHt46nUnR1zK5gtfM6xn3To+7pp3VsseuYtacuTavtj2QmOZVw/HVIqIRTmUM2hZyA21Np+zloJnmUMHPOIYlC5vu1Z1DOLMXeqzcPgV18Rm98gnnjn/nRzI9mIjoz/pnxz79W8MeRfAoOaArQgAY0BWhAU4B2rTu/i+ydUxUE5gAAAABJRU5ErkJggg==";

const upload = (image) => ({name:"synthetic.png",mimeType:"image/png",buffer:Buffer.from(image,"base64")});

async function login(page,data) {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(data.student);
  await page.getByLabel("Password").fill(data.password);
  await page.getByRole("button",{name:"Log in",exact:true}).click();
  await expect(page.locator("#identity")).toBeVisible();
}

test("profile pictures and club logos crop, persist and restore their fallbacks",async ({page,browserName})=>{
  const data=JSON.parse(process.env.CLUBOS_BROWSER_FIXTURES)[browserName].identity_images;
  const output=browserName==="chromium" ? process.env.CLUBOS_IMAGE_PREVIEW_DIR : null;
  if (output) await mkdir(output,{recursive:true});
  const capture=async name=>{if(output) await page.screenshot({path:join(output,name+".png")});};
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.setViewportSize({width:1440,height:1000});
  await login(page,data);
  await page.goto("/app/settings");
  const avatar=page.locator("#identity .avatar");
  await expect(avatar.locator(".identity-initials")).toBeVisible();
  const profile=page.getByRole("form",{name:"Profile picture editor"});
  const profileFile=profile.getByLabel("Choose profile picture");
  await profileFile.setInputFiles(upload(green));
  await expect(profile.getByRole("img",{name:"Circular crop preview"})).toBeVisible();
  await profile.getByRole("slider",{name:"Zoom"}).focus();
  await page.keyboard.press("ArrowRight");
  await capture("profile-settings");
  await profile.getByRole("button",{name:"Save profile picture"}).click();
  await expect(profile.getByText("Profile picture saved.")).toBeVisible();
  await expect(avatar.locator("img")).toBeVisible();
  await profileFile.setInputFiles(upload(gold));
  await profile.getByRole("button",{name:"Save profile picture"}).click();
  await expect(profile.getByText("Profile picture saved.")).toBeVisible();
  await page.locator("#identity summary").click();
  await page.getByRole("button",{name:"Sign out"}).click();
  await expect(page).toHaveURL(/\/login$/);
  await login(page,data);
  await expect(avatar.locator("img")).toBeVisible();
  await page.goto("/app/settings");
  await profile.getByRole("button",{name:"Remove profile picture"}).click();
  await expect(avatar.locator(".identity-initials")).toBeVisible();

  await page.goto("/app/club?club="+data.club);
  const clubIdentity=page.locator(".club-information .club-identity-icon");
  await expect(clubIdentity.locator("svg")).toBeVisible();
  const customize=page.getByRole("button",{name:"Edit club",exact:true});
  await customize.click();
  const dialog=page.getByRole("dialog",{name:"Edit club"});
  await dialog.getByLabel("Description (optional)").fill("A club for collecting and sharing field observations.");
  await dialog.getByRole("tab",{name:"Club details"}).focus();
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("tab",{name:"Club icon & logo"})).toHaveAttribute("aria-selected","true");
  const logo=dialog.getByRole("form",{name:"Club logo editor"});
  await logo.getByLabel("Choose club logo").setInputFiles(upload(gold));
  await expect(logo.getByRole("img",{name:"Circular crop preview"})).toBeVisible();
  await capture("club-logo-customization");
  await page.setViewportSize({width:390,height:844});
  await capture("mobile-customization");
  await page.route("**/identity-images/clubs/**",route=>route.request().method()==="PUT"
    ? route.fulfill({status:503,json:{detail:"Image scanning is unavailable."}}) : route.continue());
  await dialog.getByRole("button",{name:"Save changes"}).click();
  await expect(dialog.getByText(/Club details and icon saved\. The logo change needs a retry/)).toBeVisible();
  await expect(page.locator(".club-success-feedback .success-feedback")).toHaveCount(0);
  await expect(page.locator(".club-description")).toHaveText("A club for collecting and sharing field observations.");
  await page.unroute("**/identity-images/clubs/**");
  await dialog.getByRole("button",{name:"Save changes"}).click();
  await expect(dialog).toBeHidden();
  await expect(clubIdentity.locator("img")).toBeVisible();
  await page.reload();
  await expect(clubIdentity.locator("img")).toBeVisible();
  await page.setViewportSize({width:1440,height:1000});
  await capture("individual-club");
  await page.goto("/app/clubs");
  const clubRow=page.getByRole("article").filter({has:page.getByRole("heading",{name:"Nature Club",exact:true})});
  await expect(clubRow.locator(".club-identity-icon img")).toBeVisible();
  await expect(clubRow.locator(".directory-category svg")).toHaveCount(0);
  await expect(clubRow.locator(".club-identity-icon")).toHaveCount(1);
  await capture("club-directory");

  await page.goto("/app/club?club="+data.club);
  await customize.click();
  await dialog.getByRole("tab",{name:"Club icon & logo"}).click();
  await logo.getByLabel("Choose club logo").setInputFiles(upload(green));
  await expect(logo.getByRole("img",{name:"Circular crop preview"})).toBeVisible();
  await dialog.getByRole("button",{name:"Save changes"}).click();
  await expect(dialog).toBeHidden();
  await customize.click();
  await dialog.getByRole("tab",{name:"Club icon & logo"}).click();
  await logo.getByRole("button",{name:"Remove club logo"}).click();
  await expect(logo.getByText("Club logo will be removed when you save.")).toBeVisible();
  await dialog.getByRole("button",{name:"Save changes"}).click();
  await expect(dialog).toBeHidden();
  await expect(clubIdentity.locator("svg")).toBeVisible();
  await expect(clubIdentity).toHaveAttribute("data-colour","olive");
});
