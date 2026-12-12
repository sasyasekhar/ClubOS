import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

test("replacement cards depend on the viewer and attachments open inside ClubOS",async ({browser,browserName,baseURL})=>{
  const data=JSON.parse(process.env.CLUBOS_BROWSER_FIXTURES)[browserName].activity_preview;
  const output=browserName==="chromium" && process.env.CLUBOS_ACTIVITY_PREVIEWS;
  if (output) await mkdir(output,{recursive:true});
  for (const role of ["student","teacher","ordinary"]) {
    const page=await browser.newPage({baseURL,viewport:{width:1440,height:1000},reducedMotion:"reduce"});
    try {
      await page.goto("/login");
      await page.getByLabel("Username or email").fill(data[role]);
      await page.getByLabel("Password").fill(data.password);
      await page.getByRole("button",{name:"Log in",exact:true}).click();
      await expect(page.locator("#identity")).toBeVisible();
      await page.goto("/app/club?club="+data.club);
      const card=page.getByRole("article").filter({has:page.getByRole("heading",{name:/^Campus bird count/})});
      await expect(card).toHaveCount(1);
      const expected=role==="ordinary" ? "Campus bird count" : "Campus bird count update";
      await expect(card.getByRole("heading",{name:expected,exact:true})).toBeVisible();
      await card.scrollIntoViewIfNeeded();
      if (output) await page.screenshot({path:join(output,role+"-activity.png"),animations:"disabled"});
      if (role==="ordinary") {
        await card.getByRole("button",{name:"View details"}).click();
        const original=page.getByRole("dialog",{name:expected});
        await expect(original.getByText(/Members counted 18 species/)).toBeVisible();
        await expect(original.getByRole("button",{name:/published-observations.png/})).toBeVisible();
        continue;
      }
      await expect(card.getByText("Update awaiting approval")).toBeVisible();
      if (role==="teacher") {
        await card.getByRole("button",{name:"Review",exact:true}).click();
        const review=page.getByRole("dialog",{name:expected});
        await expect(review.getByRole("button",{name:"Approve activity"})).toBeVisible();
        await expect(review.getByText("More actions",{exact:true})).toBeVisible();
        continue;
      }
      await card.getByRole("button",{name:"View details"}).click();
      const details=page.getByRole("dialog",{name:expected});
      const image=details.getByRole("button",{name:/field-observations.png/});
      await expect(image.locator("img")).toBeVisible();
      if (output) await page.screenshot({path:join(output,"activity-details.png"),animations:"disabled"});
      const published=details.getByRole("button",{name:"Currently published version"});
      await expect(published).toHaveAttribute("aria-expanded","false");
      await published.press("Enter");
      await expect(published).toHaveAttribute("aria-expanded","true");
      const publishedDetail=details.locator(".published-version-detail");
      await expect(publishedDetail.getByRole("heading",{name:"Campus bird count",exact:true})).toBeVisible();
      await expect(publishedDetail.getByText(/Members counted 18 species/)).toBeVisible();
      const currentAttachment=publishedDetail.getByRole("button",{name:/published-observations.png/});
      await expect(currentAttachment.locator("img")).toBeVisible();
      await currentAttachment.click();
      const publishedViewer=page.getByRole("dialog",{name:"published-observations.png"});
      await expect(publishedViewer.getByRole("img")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(currentAttachment).toBeFocused();
      await published.scrollIntoViewIfNeeded();
      if (output) await page.screenshot({path:join(output,"published-version-desktop.png"),animations:"disabled"});
      await page.setViewportSize({width:390,height:844});
      await published.scrollIntoViewIfNeeded();
      if (output) await page.screenshot({path:join(output,"published-version-mobile.png"),animations:"disabled"});
      await published.press("Space");
      await expect(published).toHaveAttribute("aria-expanded","false");
      await expect(currentAttachment).toBeHidden();
      await page.setViewportSize({width:1440,height:1000});
      let downloads=0;
      page.on("download",()=>{downloads++;});
      await image.focus();
      await page.keyboard.press("Enter");
      const viewer=page.getByRole("dialog",{name:"field-observations.png"});
      await expect(viewer.getByRole("img",{name:"field-observations.png"})).toBeVisible();
      await page.setViewportSize({width:390,height:844});
      if (output) await page.screenshot({path:join(output,"image-preview.png"),animations:"disabled"});
      await page.keyboard.press("Escape");
      await expect(image).toBeFocused();
      await details.getByRole("button",{name:/survey-notes.pdf/}).click();
      const document=page.getByRole("dialog",{name:"survey-notes.pdf"});
      await expect(document.getByText("Page 1 of 2")).toBeVisible();
      await document.getByRole("button",{name:"Next page"}).click();
      await expect(document.getByText("Page 2 of 2")).toBeVisible();
      await document.getByRole("button",{name:"Close",exact:true}).click();
      expect(downloads).toBe(0);
    } finally { await page.close(); }
  }
});
