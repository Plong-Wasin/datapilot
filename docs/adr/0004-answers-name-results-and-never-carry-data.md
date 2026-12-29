# Generated UI names a query result and never carries the data

The model writes OpenUI Lang that names a query result id and its columns; the browser fetches the rows through an endpoint that checks access again. Letting the model write numbers into components would be simpler, but a wrong digit would look exactly like a right one, and saved answers would keep showing data after access was removed.
