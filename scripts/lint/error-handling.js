function isUsefulRead(reference) {
	const identifier = reference.identifier;
	return (
		reference.isRead() &&
		!(identifier.parent?.type === "UnaryExpression" && identifier.parent.operator === "void")
	);
}

export default {
	rules: {
		"handle-caught-error": {
			meta: {
				type: "problem",
				schema: [],
				messages: {
					missing:
						"Capture the caught error: ignoring it hides the cause of the failure. Handle, report, or rethrow it.",
					unused:
						"Use the caught error: ignoring it hides the cause of the failure. Handle, report, or rethrow it; discarding it with void is not handling it.",
				},
			},
			create(context) {
				return {
					CatchClause(node) {
						if (!node.param) {
							context.report({ node, messageId: "missing" });
							return;
						}

						const variables = context.sourceCode.getDeclaredVariables(node);

						if (!variables.some((variable) => variable.references.some(isUsefulRead))) {
							context.report({ node: node.param, messageId: "unused" });
						}
					},
				};
			},
		},
		"no-promise-catch": {
			meta: {
				type: "problem",
				schema: [],
				messages: {
					promiseCatch:
						"Avoid Promise .catch(): use await and try/catch so the error is captured and handled explicitly.",
				},
			},
			create(context) {
				return {
					CallExpression(node) {
						const callee = node.callee;

						if (callee.type !== "MemberExpression") return;
						const property = callee.property;
						const isCatch =
							!callee.computed && property.type === "Identifier" && property.name === "catch";
						const isComputedCatch =
							callee.computed && property.type === "Literal" && property.value === "catch";

						if (isCatch || isComputedCatch) context.report({ node, messageId: "promiseCatch" });
					},
				};
			},
		},
	},
};
