import { clubImageURL, displayIdentityImage } from "./identity-image.js";
import { countLabel, element, isCount, link, readable, pageURL } from "../core/workspace-ui.js";

export function icon(name, sprite = "ui") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon"); svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "20"); svg.setAttribute("height", "20");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", "/static/icons/" + sprite + ".svg#" + name); svg.append(use);
  return svg;
}
export function clubSymbol(club) {
  const symbol = element("span",null,"club-identity-icon");
  symbol.dataset.colour=club.colour_key || "forest";
  symbol.append(icon(club.icon_key || "users-round","clubs"));
  if (club.club_id) void displayIdentityImage(symbol,clubImageURL(club.club_id));
  return symbol;
}
const statusStyles = {
  APPROVED:["success","check"], ACTIVE:["success","check"], SELECTED:["success","check"],
  CHANGES_REQUESTED:["warning","info"], REJECTED:["error","close"],
  PENDING:["neutral","clock"], DRAFT:["neutral","pencil"],
};
export function applyStatusStyle(node, status) {
  const style = statusStyles[status];
  if (style) node.dataset.semantic = style[0];
  return style?.[1];
}
export function badge(value) {
  const label = element("span", readable(value), "status-pill");
  label.dataset.status = value;
  applyStatusStyle(label,value);
  return label;
}
export function metrics(parent, values) {
  const grid = element("div", null, "metrics");
  for (const [label, value] of values) {
    if (!isCount(value)) continue;
    const item = element("div", null, "metric");
    item.append(element("strong", value), element("span", label)); grid.append(item);
  }
  parent.append(grid);
}
export function heading(parent, title, action) {
  const header = element("header", null, "section-heading");
  header.append(element("h2", title));
  if (action) header.append(action);
  parent.append(header);
  return header;
}
export function clubCard(parent, club, {manage = false} = {}) {
  const card = element("article", null, "club-card");
  const symbol = clubSymbol({...club,club_id:club.club_id || club.id});
  card.append(symbol, element("h3", club.name || club.club_name), badge(club.status));
  if (club.category) card.append(element("p", club.category));
  if (club.role) card.append(element("p", readable(club.role).replace("rep", "representative")));
  const activities = countLabel(club.activity_count, "activity", "activities");
  if (activities !== null) card.append(element("p", activities));
  if (manage) card.append(link("Manage club", pageURL("club", {club:club.id || club.club_id})));
  parent.append(card);
  return card;
}
export function disclosure(parent, title, open = false) {
  const details = element("details", null, "disclosure-section");
  details.open = open; details.append(element("summary", title)); parent.append(details);
  return details;
}
export function dateLabel(value) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value))
    return new Date(value + "T00:00:00").toLocaleDateString(undefined, {day:"numeric", month:"short", year:"numeric"});
  return new Date(value).toLocaleString(undefined, {day:"numeric", month:"short", hour:"numeric", minute:"2-digit"});
}
