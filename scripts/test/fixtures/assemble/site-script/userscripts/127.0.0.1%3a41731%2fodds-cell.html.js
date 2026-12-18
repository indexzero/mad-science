// Stand-in for a site script: a file no registry entry names, whose scope is
// its file name. This one means http://127.0.0.1:41731/odds-cell.html.
export default function run({ document }) {
  void document;
}
