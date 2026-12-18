import WebKit

func block(_ controller: WKUserContentController, list: WKContentRuleList) {
    controller.add(list)
}
